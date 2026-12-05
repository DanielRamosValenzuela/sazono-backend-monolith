import { ConflictException, Logger } from '@nestjs/common';
import {
  type Payment,
  type PaymentAttempt,
  PaymentAttemptStatus,
  type Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { PAYMENT_IDEMPOTENCY_KEY_REUSED_BODY } from './idempotent-payment';
import { PAYMENT_IN_REVIEW_BODY } from './require-settled-charge';

export const IDEMPOTENT_REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

export const PAYMENT_IN_PROGRESS_BODY = {
  message:
    'Ya hay un pago en curso para esta cuenta. Espera unos segundos antes de reintentar.',
  code: 'PAYMENT_IN_PROGRESS',
};

const logger = new Logger('PaymentAttemptIdempotency');

export type KeyedPaymentAttempt = PaymentAttempt & { payment: Payment | null };

export type AttemptKeyScope = { billId: string } | { tableId: string };

export type ExpectedAttemptContext = {
  tipAmount: Prisma.Decimal;
  totalAmount?: Prisma.Decimal;
  orderId?: string;
  participantId?: string;
};

export type AttemptReplay = {
  payment: Payment;
  attempt: KeyedPaymentAttempt;
};

export async function findAttemptByKey(
  prisma: Pick<PrismaService, 'paymentAttempt'>,
  key: string,
  scope: AttemptKeyScope,
): Promise<KeyedPaymentAttempt | null> {
  return prisma.paymentAttempt.findFirst({
    where: {
      idempotencyKey: key,
      createdAt: { gte: new Date(Date.now() - IDEMPOTENT_REPLAY_WINDOW_MS) },
      ...('billId' in scope
        ? { billId: scope.billId }
        : { bill: { tableSession: { tableId: scope.tableId } } }),
    },
    include: { payment: true },
    orderBy: { createdAt: 'desc' },
  });
}

export function evaluateAttemptReplay(
  attempt: KeyedPaymentAttempt | null,
  expected: ExpectedAttemptContext,
): AttemptReplay | null {
  if (!attempt) {
    return null;
  }

  if (
    attempt.orderId !== (expected.orderId ?? null) ||
    attempt.billSplitParticipantId !== (expected.participantId ?? null) ||
    !attempt.tipAmount?.equals(expected.tipAmount) ||
    (expected.totalAmount && !attempt.amount?.equals(expected.totalAmount))
  ) {
    throw new ConflictException(PAYMENT_IDEMPOTENCY_KEY_REUSED_BODY);
  }

  if (attempt.status === PaymentAttemptStatus.SUCCEEDED && attempt.payment) {
    logger.log(`Pago idempotente repetido: intento ${attempt.id}`);

    return { payment: attempt.payment, attempt };
  }

  if (attempt.status === PaymentAttemptStatus.PENDING) {
    throw new ConflictException(
      attempt.providerReference !== null
        ? PAYMENT_IN_REVIEW_BODY
        : PAYMENT_IN_PROGRESS_BODY,
    );
  }

  throw new ConflictException(PAYMENT_IDEMPOTENCY_KEY_REUSED_BODY);
}
