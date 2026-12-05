import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  type PaymentMethod,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import { applyPaymentToBill } from './apply-payment-to-bill';
import { assertTipWithinLimit } from './assert-tip-within-limit';
import { billNotPayableException } from './bill-not-payable';
import { ApprovedChargeCompensationService } from './approved-charge-compensation.service';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import {
  ChargePaymentService,
  type ChargePaymentCheckout,
  type ChargePaymentResult,
} from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import {
  buildIdempotentPaymentReference,
  findIdempotentPayment,
  IDEMPOTENT_REPLAY_FAILURE_REASON,
  type IdempotentPaymentLookup,
} from './idempotent-payment';
import { mapPaymentResult } from './payment-result-mapper';
import {
  OFFLINE_PAYMENT_RECORDER,
  type OfflinePaymentRecorderPort,
} from './ports/offline-payment-recorder.port';
import { holdPendingCharge } from './hold-pending-charge';
import {
  describeFailure,
  mapPaymentTransactionError,
  releaseFailedAttempt,
} from './release-failed-attempt';
import { reconcileBillSplit } from './reconcile-bill-split';
import {
  assertNoPaymentBlockers,
  readPaymentGuards,
} from './read-payment-guards';
import { requireSettledCharge } from './require-settled-charge';
import {
  assertPrincipalFitsBill,
  reservePaymentAttempt,
} from './reserve-payment-attempt';
import { PaymentChannel } from '../domain/payment-channel';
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
  idempotencyKey?: string;
};

@Injectable()
export class SettleBillPaymentService {
  private readonly logger = new Logger(SettleBillPaymentService.name);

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
    channel: PaymentChannel,
    bill: PayableBill,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    checkout?: ChargePaymentCheckout,
    collector?: PaymentCollector,
    attemptIdempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    const lookup = this.buildIdempotencyLookup(
      bill.id,
      amount,
      tipDelta,
      collector,
    );

    if (!lookup) {
      return this.settle(
        channel,
        bill,
        amount,
        tipDelta,
        checkout,
        collector,
        attemptIdempotencyKey,
      );
    }

    try {
      return await this.settle(
        channel,
        bill,
        amount,
        tipDelta,
        checkout,
        collector,
        attemptIdempotencyKey,
      );
    } catch (error) {
      const booked = await this.findBookedPayment(lookup);

      if (booked) {
        return mapPaymentResult(booked.payment, booked.bill, null);
      }

      throw error;
    }
  }

  private buildIdempotencyLookup(
    billId: string,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    collector?: PaymentCollector,
  ): IdempotentPaymentLookup | null {
    if (!collector?.idempotencyKey) {
      return null;
    }

    return {
      billId,
      idempotencyKey: collector.idempotencyKey,
      provider: this.offlinePaymentRecorder.providerName,
      paidAmount: amount.add(tipDelta),
      tipAmount: tipDelta,
      staffUserId: collector.staffUserId,
    };
  }

  private async findBookedPayment(lookup: IdempotentPaymentLookup) {
    try {
      return await findIdempotentPayment(this.prisma, lookup);
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }

      return null;
    }
  }

  private async settle(
    channel: PaymentChannel,
    bill: PayableBill,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    checkout?: ChargePaymentCheckout,
    collector?: PaymentCollector,
    attemptIdempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    if (!PAYABLE_BILL_STATUSES.includes(bill.status)) {
      throw billNotPayableException();
    }

    if (amount.lte(0)) {
      throw new BadRequestException('El monto a pagar debe ser mayor a cero.');
    }

    if (tipDelta.lt(0)) {
      throw new BadRequestException('La propina no puede ser negativa.');
    }

    if (amount.gt(bill.remainingAmount)) {
      throw new ConflictException({
        message: 'El monto pagado supera el saldo pendiente de la cuenta.',
        code: 'PAYMENT_EXCEEDS_REMAINING',
        remainingAmount: bill.remainingAmount.toString(),
      });
    }

    assertTipWithinLimit(tipDelta, amount);

    if (channel === PaymentChannel.STAFF_OFFLINE) {
      return this.settleOffline(bill, amount, tipDelta, collector);
    }

    const paidAmount = amount.add(tipDelta);

    const attempt = await reservePaymentAttempt(this.prisma, {
      billId: bill.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      provider: this.offlinePaymentRecorder.providerName,
      principalAmount: amount,
      checkPaymentInReview: true,
      idempotencyKey: attemptIdempotencyKey,
    });

    let charge: ChargePaymentResult | undefined;

    try {
      charge = await this.chargePaymentService.execute({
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

        throw new ConflictException({
          message:
            'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
          code: 'PAYMENT_REJECTED',
        });
      }

      const idempotencyLookup = this.buildIdempotencyLookup(
        bill.id,
        amount,
        tipDelta,
        collector,
      );

      const result = await this.prisma.$transaction(async (tx) => {
        const lockedBill = await lockAndReadBill(tx, bill.id);

        if (idempotencyLookup) {
          const booked = await findIdempotentPayment(tx, idempotencyLookup);

          if (booked) {
            await tx.paymentAttempt.updateMany({
              where: {
                id: attempt.id,
                status: PaymentAttemptStatus.PENDING,
              },
              data: {
                status: PaymentAttemptStatus.FAILED,
                failureReason: IDEMPOTENT_REPLAY_FAILURE_REASON,
              },
            });

            return {
              payment: booked.payment,
              billAfterPayment: booked.bill,
            };
          }
        }

        await assertNoActiveTerminalCharge(tx, bill.id);

        const payment = await this.finalizePaymentService.execute(tx, {
          attemptId: attempt.id,
          billId: bill.id,
          amount: paidAmount,
          currency: bill.currency,
          provider: chargeResult.providerName,
          providerReference: idempotencyLookup
            ? buildIdempotentPaymentReference(
                bill.id,
                idempotencyLookup.idempotencyKey,
              )
            : chargeResult.providerReference,
          tipAmount: tipDelta,
          method: collector?.method ?? chargeResult.paymentMethod,
          staffUserId: collector?.staffUserId,
          source: collector?.source ?? PaymentSource.WEB_QR,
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

        await reconcileBillSplit(tx, bill.id);

        return { payment, billAfterPayment };
      });

      return mapPaymentResult(result.payment, result.billAfterPayment, null);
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
          restaurantId: bill.restaurantId,
          amount: paidAmount,
          currency: bill.currency,
        },
      });

      throw mapPaymentTransactionError(error);
    }
  }

  private async settleOffline(
    bill: PayableBill,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    collector?: PaymentCollector,
  ): Promise<PaymentResultResponseDto> {
    const paidAmount = amount.add(tipDelta);
    const attemptId = randomUUID();
    const provider = this.offlinePaymentRecorder.providerName;
    const idempotencyLookup = this.buildIdempotencyLookup(
      bill.id,
      amount,
      tipDelta,
      collector,
    );
    let attemptReserved = false;

    try {
      const charge = await this.chargePaymentService.execute({
        channel: PaymentChannel.STAFF_OFFLINE,
        restaurantId: bill.restaurantId,
        attemptId,
        amount: paidAmount,
        tipAmount: tipDelta,
        currency: bill.currency,
        description: `Pago de cuenta ${bill.id}`,
      });
      const chargeResult = requireSettledCharge(charge);

      if (!chargeResult.approved) {
        throw new ConflictException({
          message:
            'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
          code: 'PAYMENT_REJECTED',
        });
      }

      const providerReference = idempotencyLookup
        ? buildIdempotentPaymentReference(
            bill.id,
            idempotencyLookup.idempotencyKey,
          )
        : chargeResult.providerReference;

      const result = await this.prisma.$transaction(async (tx) => {
        const lockedBill = await lockAndReadBill(tx, bill.id);

        const guards = await readPaymentGuards(tx, bill.id, {
          idempotentPayment: idempotencyLookup
            ? { provider, providerReference: providerReference as string }
            : undefined,
        });

        if (idempotencyLookup && guards.idempotentPaymentExists) {
          const booked = await findIdempotentPayment(tx, idempotencyLookup);

          if (booked) {
            return {
              payment: booked.payment,
              billAfterPayment: booked.bill,
            };
          }
        }

        assertNoPaymentBlockers(guards);
        assertPrincipalFitsBill(lockedBill, amount);

        attemptReserved = true;

        const payment = await this.finalizePaymentService.execute(tx, {
          attemptId,
          billId: bill.id,
          amount: paidAmount,
          currency: bill.currency,
          provider: chargeResult.providerName,
          providerReference,
          tipAmount: tipDelta,
          method: collector?.method ?? chargeResult.paymentMethod,
          staffUserId: collector?.staffUserId,
          source: collector?.source ?? PaymentSource.WEB_QR,
          gatewayMeta: chargeResult.gatewayMeta,
          billAlreadyLocked: true,
          attemptAlreadySucceeded: true,
        });

        await tx.paymentAttempt.create({
          data: {
            id: attemptId,
            billId: bill.id,
            amount: paidAmount,
            tipAmount: tipDelta,
            provider,
            providerReference: providerReference ?? null,
            status: PaymentAttemptStatus.SUCCEEDED,
          },
        });

        const billAfterPayment = await applyPaymentToBill(
          tx,
          bill.id,
          paidAmount,
          tipDelta,
          lockedBill,
        );

        await reconcileBillSplit(tx, bill.id);

        return { payment, billAfterPayment };
      });

      return mapPaymentResult(result.payment, result.billAfterPayment, null);
    } catch (error) {
      if (attemptReserved) {
        await this.recordFailedAttempt({
          id: attemptId,
          billId: bill.id,
          amount: paidAmount,
          tipAmount: tipDelta,
          provider,
          failureReason: describeFailure(error),
        });
      }

      throw mapPaymentTransactionError(error);
    }
  }

  private async recordFailedAttempt(
    data: Prisma.PaymentAttemptUncheckedCreateInput,
  ): Promise<void> {
    try {
      await this.prisma.paymentAttempt.createMany({
        data: [{ ...data, status: PaymentAttemptStatus.FAILED }],
        skipDuplicates: true,
      });
    } catch (cleanupError) {
      this.logger.error(
        `No se pudo registrar el intento de pago fallido ${String(data.id)}.`,
        cleanupError instanceof Error
          ? cleanupError.stack
          : String(cleanupError),
      );
    }
  }
}
