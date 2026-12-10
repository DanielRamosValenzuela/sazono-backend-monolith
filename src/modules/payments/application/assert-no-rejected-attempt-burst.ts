import { HttpException, HttpStatus } from '@nestjs/common';
import { PaymentAttemptStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  ABORTED_FAILURE_REASON,
  MISSING_ADAPTER_FAILURE_REASON,
  MISSING_PROVIDER_REFERENCE_FAILURE_REASON,
  NETWORK_ERROR_FAILURE_REASON,
  NOT_FOUND_AT_PROVIDER_FAILURE_REASON,
  TIMEOUT_FAILURE_REASON,
  UNEXPECTED_REDIRECT_FAILURE_REASON,
  UNKNOWN_TOKEN_FAILURE_REASON,
  UNRECONCILED_APPROVAL_FAILURE_REASON,
} from '../domain/redirect-failure-reasons';
import {
  AUTO_REFUND_FAILURE_REASON,
  MANUAL_RECONCILIATION_FAILURE_REASON,
} from './approved-charge-compensation.service';
import { IDEMPOTENT_REPLAY_FAILURE_REASON } from './idempotent-payment';

export const PAYMENT_TEMPORARILY_BLOCKED_CODE = 'PAYMENT_TEMPORARILY_BLOCKED';
export const REJECTED_ATTEMPTS_LIMIT = 5;
export const REJECTED_ATTEMPTS_WINDOW_MS = 10 * 60 * 1000;

const NOT_A_REJECTION_REASONS = [
  ABORTED_FAILURE_REASON,
  TIMEOUT_FAILURE_REASON,
  UNKNOWN_TOKEN_FAILURE_REASON,
  MISSING_ADAPTER_FAILURE_REASON,
  UNEXPECTED_REDIRECT_FAILURE_REASON,
  NOT_FOUND_AT_PROVIDER_FAILURE_REASON,
  MISSING_PROVIDER_REFERENCE_FAILURE_REASON,
  NETWORK_ERROR_FAILURE_REASON,
  UNRECONCILED_APPROVAL_FAILURE_REASON,
  AUTO_REFUND_FAILURE_REASON,
  MANUAL_RECONCILIATION_FAILURE_REASON,
  IDEMPOTENT_REPLAY_FAILURE_REASON,
];

export async function assertNoRejectedAttemptBurst(
  prisma: Pick<PrismaService, 'paymentAttempt'>,
  billId: string,
  now: Date = new Date(),
): Promise<void> {
  const recent = await prisma.paymentAttempt.findMany({
    where: {
      billId,
      status: PaymentAttemptStatus.FAILED,
      updatedAt: { gte: new Date(now.getTime() - REJECTED_ATTEMPTS_WINDOW_MS) },
      OR: [
        { failureReason: null },
        { failureReason: { notIn: NOT_A_REJECTION_REASONS } },
      ],
    },
    select: { updatedAt: true },
    orderBy: { updatedAt: 'desc' },
    take: REJECTED_ATTEMPTS_LIMIT,
  });

  if (recent.length < REJECTED_ATTEMPTS_LIMIT) {
    return;
  }

  const releasedAt =
    recent[REJECTED_ATTEMPTS_LIMIT - 1].updatedAt.getTime() +
    REJECTED_ATTEMPTS_WINDOW_MS;

  throw new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      code: PAYMENT_TEMPORARILY_BLOCKED_CODE,
      message:
        'Detectamos varios pagos rechazados seguidos en esta cuenta. Por seguridad, espera unos minutos antes de intentar de nuevo o pide ayuda al personal.',
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((releasedAt - now.getTime()) / 1000),
      ),
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
