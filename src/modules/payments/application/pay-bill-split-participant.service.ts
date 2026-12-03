import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { applyPaymentToBill } from './apply-payment-to-bill';
import { buildCheckoutFromDto } from './build-checkout-from-dto';
import { ChargePaymentService } from './charge-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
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
import { updateBillSplitStatus } from './update-bill-split-status';
import type {
  PayBillSplitParticipantDto,
  PaymentResultResponseDto,
} from '../presentation/http/dto/payments.dto';

const PAYABLE_PARTICIPANT_STATUSES: BillSplitParticipantStatus[] = [
  BillSplitParticipantStatus.PENDING,
  BillSplitParticipantStatus.PARTIALLY_PAID,
  BillSplitParticipantStatus.FAILED,
];

@Injectable()
export class PayBillSplitParticipantService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OFFLINE_PAYMENT_RECORDER)
    private readonly offlinePaymentRecorder: OfflinePaymentRecorderPort,
    private readonly chargePaymentService: ChargePaymentService,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
  ) {}
  async execute(
    participantToken: string,
    dto: PayBillSplitParticipantDto,
  ): Promise<PaymentResultResponseDto> {
    const participant = await this.prisma.billSplitParticipant.findFirst({
      where: {
        participantToken,
      },
      include: {
        billSplit: {
          include: {
            bill: {
              include: {
                branch: {
                  include: {
                    restaurant: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!participant) {
      throw new NotFoundException(
        'El participante del split indicado no existe.',
      );
    }

    const bill = participant.billSplit.bill;

    if (
      bill.status !== BillStatus.OPEN &&
      bill.status !== BillStatus.PARTIALLY_PAID
    ) {
      throw new ConflictException(
        'La cuenta asociada al split ya no admite pagos.',
      );
    }

    if (!PAYABLE_PARTICIPANT_STATUSES.includes(participant.status)) {
      throw new ConflictException(
        'Este participante ya completo su pago o fue cancelado.',
      );
    }

    const tipDelta = new Prisma.Decimal(dto.tipAmount ?? 0);

    if (tipDelta.lt(0)) {
      throw new BadRequestException('La propina no puede ser negativa.');
    }

    const allocationRemaining = participant.allocatedAmount.sub(
      participant.paidAmount,
    );

    if (allocationRemaining.lte(0)) {
      throw new ConflictException(
        'Este participante no tiene saldo pendiente.',
      );
    }

    const paidAmount = allocationRemaining.add(tipDelta);
    const currency = bill.branch.restaurant.currency;
    const checkout = buildCheckoutFromDto(dto);

    await assertNoPaymentInReview(this.prisma, bill.id);

    const attempt = await this.prisma.paymentAttempt.create({
      data: {
        billId: bill.id,
        amount: paidAmount,
        tipAmount: tipDelta,
        billSplitParticipantId: participant.id,
        provider: this.offlinePaymentRecorder.providerName,
        status: PaymentAttemptStatus.PENDING,
      },
    });

    const charge = await this.chargePaymentService.execute({
      channel: PaymentChannel.QR_ONLINE,
      restaurantId: bill.branch.restaurantId,
      attemptId: attempt.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      currency,
      description: `Split bill participante ${participant.id}`,
      checkout,
    });

    if (charge.kind === 'PENDING') {
      await holdPendingCharge(this.prisma, attempt.id, charge);
    }

    const chargeResult = requireSettledCharge(charge);

    if (!chargeResult.approved) {
      await this.prisma.$transaction(async (tx) => {
        await this.failPaymentService.execute(tx, {
          attemptId: attempt.id,
          providerReference: chargeResult.providerReference,
          failureReason:
            chargeResult.failureReason ?? 'Pago rechazado por el proveedor.',
        });

        await tx.billSplitParticipant.update({
          where: {
            id: participant.id,
          },
          data: {
            status: BillSplitParticipantStatus.FAILED,
          },
        });
      });

      throw new ConflictException(
        'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
      );
    }

    const settling = this.prisma.$transaction(async (tx) => {
      const newPaidAmount = participant.paidAmount.add(allocationRemaining);
      const participantStatus = newPaidAmount.gte(participant.allocatedAmount)
        ? BillSplitParticipantStatus.PAID
        : BillSplitParticipantStatus.PARTIALLY_PAID;

      const claim = await tx.billSplitParticipant.updateMany({
        where: {
          id: participant.id,
          status: { in: PAYABLE_PARTICIPANT_STATUSES },
          paidAmount: participant.paidAmount,
        },
        data: {
          paidAmount: newPaidAmount,
          status: participantStatus,
        },
      });

      if (claim.count === 0) {
        throw new ConflictException(
          'Este participante ya completo su pago o fue cancelado.',
        );
      }

      const payment = await this.finalizePaymentService.execute(tx, {
        attemptId: attempt.id,
        billId: bill.id,
        billSplitParticipantId: participant.id,
        amount: paidAmount,
        currency,
        provider: chargeResult.providerName,
        providerReference: chargeResult.providerReference,
        tipAmount: tipDelta,
        method: chargeResult.paymentMethod,
        source: PaymentSource.WEB_QR,
        gatewayMeta: chargeResult.gatewayMeta,
      });

      const billAfterPayment = await applyPaymentToBill(
        tx,
        bill.id,
        paidAmount,
        tipDelta,
      );

      await updateBillSplitStatus(tx, participant.billSplitId);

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
