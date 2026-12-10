import { ConflictException } from '@nestjs/common';
import {
  BillStatus,
  type PaymentAttempt,
  PaymentAttemptStatus,
  type Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { isUniqueViolation } from '../../orders/application/order-idempotency';
import { lockAndReadBill, lockBill } from '../../billing/application/lock-bill';
import { assertNoRejectedAttemptBurst } from './assert-no-rejected-attempt-burst';
import { billNotPayableException } from './bill-not-payable';
import { PAYMENT_IN_PROGRESS_BODY } from './payment-attempt-idempotency';
import { PAYABLE_PARTICIPANT_STATUSES } from './reconcile-bill-split';
import {
  assertNoActiveCharge,
  type GuardedParticipant,
  type PaymentGuards,
  readPaymentGuards,
} from './read-payment-guards';
import { mapPaymentTransactionError } from './release-failed-attempt';
import { PAYMENT_IN_REVIEW_BODY } from './require-settled-charge';

export const PAYMENT_DUPLICATE_WINDOW_MS = 30 * 1000;

export const PARTICIPANT_NOT_PAYABLE_BODY = {
  message: 'Este participante ya completó su pago o fue cancelado.',
  code: 'PARTICIPANT_NOT_PAYABLE',
};

const PAYABLE_BILL_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

export type ReservePaymentAttemptInput = {
  billId: string;
  amount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  provider: string;
  orderId?: string;
  principalAmount?: Prisma.Decimal;
  participant?: { id: string; paidAmount: Prisma.Decimal };
  checkPaymentInReview?: boolean;
  idempotencyKey?: string;
};

type BillBalance = {
  status: BillStatus;
  remainingAmount: Prisma.Decimal;
};

export async function reservePaymentAttempt(
  prisma: PrismaService,
  input: ReservePaymentAttemptInput,
): Promise<PaymentAttempt> {
  await assertNoRejectedAttemptBurst(prisma, input.billId);

  try {
    return await prisma.$transaction(async (tx) => {
      const bill =
        input.principalAmount || input.participant
          ? await lockAndReadBill(tx, input.billId)
          : await lockOnly(tx, input.billId);

      const guards = await readPaymentGuards(tx, input.billId, {
        participantId: input.participant?.id,
        inFlight:
          input.orderId || input.participant
            ? {
                orderId: input.orderId,
                participantId: input.orderId
                  ? undefined
                  : input.participant?.id,
                since: new Date(Date.now() - PAYMENT_DUPLICATE_WINDOW_MS),
              }
            : undefined,
      });

      if (input.checkPaymentInReview && guards.paymentInReview) {
        throw new ConflictException(PAYMENT_IN_REVIEW_BODY);
      }

      assertNoActiveCharge(guards);

      if (bill) {
        assertAmountFitsBill(input, bill, guards.participant);
      }

      assertNoDuplicateInFlight(guards);

      return tx.paymentAttempt.create({
        data: {
          billId: input.billId,
          orderId: input.orderId ?? null,
          billSplitParticipantId: input.participant?.id ?? null,
          amount: input.amount,
          tipAmount: input.tipAmount,
          provider: input.provider,
          status: PaymentAttemptStatus.PENDING,
          ...(input.idempotencyKey
            ? { idempotencyKey: input.idempotencyKey }
            : {}),
        },
      });
    });
  } catch (error) {
    if (input.idempotencyKey && isUniqueViolation(error)) {
      throw new ConflictException(PAYMENT_IN_PROGRESS_BODY);
    }

    throw mapPaymentTransactionError(error);
  }
}

async function lockOnly(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<null> {
  await lockBill(tx, billId);

  return null;
}

export function assertBillAcceptsPayments(bill: BillBalance): void {
  if (!PAYABLE_BILL_STATUSES.includes(bill.status)) {
    throw billNotPayableException();
  }
}

export function assertPrincipalFitsBill(
  bill: BillBalance,
  principal: Prisma.Decimal,
): void {
  assertBillAcceptsPayments(bill);

  if (principal.gt(bill.remainingAmount)) {
    throw new ConflictException({
      message: 'El monto pagado supera el saldo pendiente de la cuenta.',
      code: 'PAYMENT_EXCEEDS_REMAINING',
      remainingAmount: bill.remainingAmount.toString(),
    });
  }
}

function assertAmountFitsBill(
  input: ReservePaymentAttemptInput,
  bill: BillBalance,
  participant: GuardedParticipant | null,
): void {
  if (input.participant) {
    assertBillAcceptsPayments(bill);

    if (
      !participant ||
      !PAYABLE_PARTICIPANT_STATUSES.includes(participant.status) ||
      !participant.paidAmount.equals(input.participant.paidAmount)
    ) {
      throw new ConflictException(PARTICIPANT_NOT_PAYABLE_BODY);
    }

    const allocationRemaining = participant.allocatedAmount.sub(
      participant.paidAmount,
    );

    if (allocationRemaining.gt(bill.remainingAmount)) {
      throw new ConflictException({
        message:
          'La cuenta cambió desde que se creó la división. Pide un nuevo enlace de pago al personal.',
        code: 'SPLIT_OUT_OF_SYNC',
        remainingAmount: bill.remainingAmount.toString(),
      });
    }

    return;
  }

  assertPrincipalFitsBill(bill, input.principalAmount as Prisma.Decimal);
}

function assertNoDuplicateInFlight(guards: PaymentGuards): void {
  if (guards.inFlightAttempt) {
    throw new ConflictException(PAYMENT_IN_PROGRESS_BODY);
  }
}
