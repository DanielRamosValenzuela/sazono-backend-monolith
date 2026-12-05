import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillStatus,
  type Payment,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import {
  applyPaymentToBill,
  type BillAfterPayment,
} from './apply-payment-to-bill';
import { ApprovedChargeCompensationService } from './approved-charge-compensation.service';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import { assertTipWithinLimit } from './assert-tip-within-limit';
import { billNotPayableException } from './bill-not-payable';
import { buildCheckoutFromDto } from './build-checkout-from-dto';
import {
  ChargePaymentService,
  type ChargePaymentResult,
} from './charge-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { toBillAfterPayment } from './idempotent-payment';
import {
  evaluateAttemptReplay,
  findAttemptByKey,
} from './payment-attempt-idempotency';
import { mapPaymentResult } from './payment-result-mapper';
import {
  OFFLINE_PAYMENT_RECORDER,
  type OfflinePaymentRecorderPort,
} from './ports/offline-payment-recorder.port';
import { holdPendingCharge } from './hold-pending-charge';
import {
  mapPaymentTransactionError,
  releaseFailedAttempt,
} from './release-failed-attempt';
import { requireSettledCharge } from './require-settled-charge';
import { PAYABLE_PARTICIPANT_STATUSES } from './reconcile-bill-split';
import {
  PARTICIPANT_NOT_PAYABLE_BODY,
  reservePaymentAttempt,
} from './reserve-payment-attempt';
import { updateBillSplitStatus } from './update-bill-split-status';
import type {
  PayBillSplitParticipantDto,
  PaymentResultResponseDto,
} from '../presentation/http/dto/payments.dto';

@Injectable()
export class PayBillSplitParticipantService {
  private readonly logger = new Logger(PayBillSplitParticipantService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OFFLINE_PAYMENT_RECORDER)
    private readonly offlinePaymentRecorder: OfflinePaymentRecorderPort,
    private readonly chargePaymentService: ChargePaymentService,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
    private readonly approvedChargeCompensation: ApprovedChargeCompensationService,
  ) {}
  async execute(
    participantToken: string,
    dto: PayBillSplitParticipantDto,
    idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    const participant = await this.prisma.billSplitParticipant.findUnique({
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
      throw new NotFoundException({
        code: 'SPLIT_PARTICIPANT_NOT_FOUND',
        message: 'El participante del split indicado no existe.',
      });
    }

    const bill = participant.billSplit.bill;
    const tipDelta = new Prisma.Decimal(dto.tipAmount ?? 0);

    if (idempotencyKey) {
      const replay = evaluateAttemptReplay(
        await findAttemptByKey(this.prisma, idempotencyKey, {
          billId: bill.id,
        }),
        { tipAmount: tipDelta, participantId: participant.id },
      );

      if (replay) {
        return mapPaymentResult(replay.payment, toBillAfterPayment(bill), null);
      }
    }

    if (
      bill.status !== BillStatus.OPEN &&
      bill.status !== BillStatus.PARTIALLY_PAID
    ) {
      throw billNotPayableException(
        'La cuenta asociada al split ya no admite pagos.',
      );
    }

    if (!PAYABLE_PARTICIPANT_STATUSES.includes(participant.status)) {
      throw new ConflictException(PARTICIPANT_NOT_PAYABLE_BODY);
    }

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

    assertTipWithinLimit(tipDelta, allocationRemaining);

    const paidAmount = allocationRemaining.add(tipDelta);
    const currency = bill.branch.restaurant.currency;
    const checkout = buildCheckoutFromDto(dto);

    const attempt = await reservePaymentAttempt(this.prisma, {
      billId: bill.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      provider: this.offlinePaymentRecorder.providerName,
      participant: { id: participant.id, paidAmount: participant.paidAmount },
      checkPaymentInReview: true,
      idempotencyKey,
    });

    let charge: ChargePaymentResult | undefined;
    let result: { payment: Payment; billAfterPayment: BillAfterPayment };

    try {
      charge = await this.chargePaymentService.execute({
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

        throw new ConflictException({
          message:
            'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
          code: 'PAYMENT_REJECTED',
        });
      }

      result = await this.prisma.$transaction(async (tx) => {
        const lockedBill = await lockAndReadBill(tx, bill.id);
        await assertNoActiveTerminalCharge(tx, bill.id);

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
          throw new ConflictException(PARTICIPANT_NOT_PAYABLE_BODY);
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
          billAlreadyLocked: true,
        });

        const billAfterPayment = await applyPaymentToBill(
          tx,
          bill.id,
          paidAmount,
          tipDelta,
          lockedBill,
        );

        await updateBillSplitStatus(tx, participant.billSplitId);

        return { payment, billAfterPayment };
      });
    } catch (error) {
      await releaseFailedAttempt(this.prisma, {
        attemptId: attempt.id,
        offlineProvider: this.offlinePaymentRecorder.providerName,
        checkout,
        charge,
        error,
        logger: this.logger,
        compensation: {
          service: this.approvedChargeCompensation,
          billId: bill.id,
          restaurantId: bill.branch.restaurantId,
          amount: paidAmount,
          currency,
        },
      });

      throw mapPaymentTransactionError(error);
    }

    return mapPaymentResult(result.payment, result.billAfterPayment, null);
  }
}
