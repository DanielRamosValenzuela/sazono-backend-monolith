import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  type PaymentMethod,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { applyPaymentToBill } from './apply-payment-to-bill';
import {
  ChargePaymentService,
  type ChargePaymentCheckout,
} from './charge-payment.service';
import { failOfflineAttemptAndRethrow } from './fail-offline-attempt';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { mapPaymentResult } from './payment-result-mapper';
import {
  OFFLINE_PAYMENT_RECORDER,
  type OfflinePaymentRecorderPort,
} from './ports/offline-payment-recorder.port';
import {
  assertNoPaymentInReview,
  holdPendingCharge,
} from './hold-pending-charge';
import { requireSettledCharge } from './require-settled-charge';
import type { PaymentChannel } from '../domain/payment-channel';
import type { PaymentResultResponseDto } from '../presentation/http/dto/payments.dto';

const PAYABLE_BILL_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

type PayableBill = {
  id: string;
  status: BillStatus;
  remainingAmount: Prisma.Decimal;
  currency: string;
  restaurantId: string;
};
export type PaymentCollector = {
  staffUserId: string;
  source: PaymentSource;
  method: PaymentMethod;
};

@Injectable()
export class SettleBillPaymentService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OFFLINE_PAYMENT_RECORDER)
    private readonly offlinePaymentRecorder: OfflinePaymentRecorderPort,
    private readonly chargePaymentService: ChargePaymentService,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
  ) {}

  async execute(
    channel: PaymentChannel,
    bill: PayableBill,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    checkout?: ChargePaymentCheckout,
    collector?: PaymentCollector,
  ): Promise<PaymentResultResponseDto> {
    if (!PAYABLE_BILL_STATUSES.includes(bill.status)) {
      throw new ConflictException(
        'La cuenta indicada no admite pagos en su estado actual.',
      );
    }

    if (amount.lte(0)) {
      throw new BadRequestException('El monto a pagar debe ser mayor a cero.');
    }

    if (tipDelta.lt(0)) {
      throw new BadRequestException('La propina no puede ser negativa.');
    }

    if (amount.gt(bill.remainingAmount)) {
      throw new BadRequestException(
        'El monto pagado supera el saldo pendiente de la cuenta.',
      );
    }

    await assertNoPaymentInReview(this.prisma, bill.id);

    const paidAmount = amount.add(tipDelta);

    const attempt = await this.prisma.paymentAttempt.create({
      data: {
        billId: bill.id,
        amount: paidAmount,
        tipAmount: tipDelta,
        provider: this.offlinePaymentRecorder.providerName,
        status: PaymentAttemptStatus.PENDING,
      },
    });

    const charge = await this.chargePaymentService.execute({
      channel,
      restaurantId: bill.restaurantId,
      attemptId: attempt.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      currency: bill.currency,
      description: `Pago de cuenta ${bill.id}`,
      checkout,
    });

    if (charge.kind === 'PENDING') {
      await holdPendingCharge(this.prisma, attempt.id, charge);
    }

    const chargeResult = requireSettledCharge(charge);

    if (!chargeResult.approved) {
      await this.failPaymentService.execute(this.prisma, {
        attemptId: attempt.id,
        providerReference: chargeResult.providerReference,
        failureReason:
          chargeResult.failureReason ?? 'Pago rechazado por el proveedor.',
      });

      throw new ConflictException(
        'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
      );
    }

    const settling = this.prisma.$transaction(async (tx) => {
      const payment = await this.finalizePaymentService.execute(tx, {
        attemptId: attempt.id,
        billId: bill.id,
        amount: paidAmount,
        currency: bill.currency,
        provider: chargeResult.providerName,
        providerReference: chargeResult.providerReference,
        tipAmount: tipDelta,
        method: collector?.method ?? chargeResult.paymentMethod,
        staffUserId: collector?.staffUserId,
        source: collector?.source ?? PaymentSource.WEB_QR,
        gatewayMeta: chargeResult.gatewayMeta,
      });

      const billAfterPayment = await applyPaymentToBill(
        tx,
        bill.id,
        paidAmount,
        tipDelta,
      );

      return { payment, billAfterPayment };
    });

    const result = await settling.catch((error: unknown) =>
      failOfflineAttemptAndRethrow(
        this.prisma,
        attempt.id,
        chargeResult.providerName === this.offlinePaymentRecorder.providerName,
        error,
      ),
    );

    return mapPaymentResult(result.payment, result.billAfterPayment, null);
  }
}
