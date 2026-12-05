import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TableStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import { assertSplitAllowsPartialPayment } from './assert-split-allows-partial-payment';
import { buildCheckoutFromDto } from './build-checkout-from-dto';
import { PaymentChannel } from '../domain/payment-channel';
import { toBillAfterPayment } from './idempotent-payment';
import {
  evaluateAttemptReplay,
  findAttemptByKey,
} from './payment-attempt-idempotency';
import { mapPaymentResult } from './payment-result-mapper';
import { SettleBillPaymentService } from './settle-bill-payment.service';
import type {
  PayQrBillDto,
  PaymentResultResponseDto,
} from '../presentation/http/dto/payments.dto';

@Injectable()
export class PayQrBillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settleBillPaymentService: SettleBillPaymentService,
  ) {}
  async execute(
    qrToken: string,
    dto: PayQrBillDto,
    idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
    });

    if (!table || table.isVirtual || table.status === TableStatus.DISABLED) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const amount = new Prisma.Decimal(dto.amount);
    const tipDelta = new Prisma.Decimal(dto.tipAmount ?? 0);

    const [activeSession, keyedAttempt] = await Promise.all([
      this.prisma.tableSession.findFirst({
        where: {
          tableId: table.id,
          status: {
            in: ACTIVE_TABLE_SESSION_STATUSES,
          },
        },
        include: {
          bill: true,
          branch: {
            include: {
              restaurant: true,
            },
          },
        },
      }),
      idempotencyKey
        ? findAttemptByKey(this.prisma, idempotencyKey, { tableId: table.id })
        : null,
    ]);

    const replay = evaluateAttemptReplay(keyedAttempt, {
      tipAmount: tipDelta,
      totalAmount: amount.add(tipDelta),
    });

    if (replay) {
      const paidBill = await this.prisma.bill.findUniqueOrThrow({
        where: { id: replay.payment.billId },
      });

      return mapPaymentResult(
        replay.payment,
        toBillAfterPayment(paidBill),
        null,
      );
    }

    if (!activeSession?.bill) {
      throw new NotFoundException(
        'La mesa no tiene una cuenta abierta para pagar.',
      );
    }

    await assertSplitAllowsPartialPayment(
      this.prisma,
      activeSession.bill.id,
      amount,
      activeSession.bill.remainingAmount,
    );

    return this.settleBillPaymentService.execute(
      PaymentChannel.QR_ONLINE,
      {
        id: activeSession.bill.id,
        status: activeSession.bill.status,
        remainingAmount: activeSession.bill.remainingAmount,
        currency: activeSession.branch.restaurant.currency,
        restaurantId: activeSession.branch.restaurantId,
      },
      amount,
      tipDelta,
      buildCheckoutFromDto(dto),
      undefined,
      idempotencyKey,
    );
  }
}
