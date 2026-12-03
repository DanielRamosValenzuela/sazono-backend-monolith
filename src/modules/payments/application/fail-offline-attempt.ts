import { PaymentAttemptStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';

export const OFFLINE_ATTEMPT_FAILURE_REASON = 'No se pudo registrar el pago.';

export async function failOfflineAttemptAndRethrow(
  prisma: PrismaService,
  attemptId: string,
  offlineCharge: boolean,
  error: unknown,
): Promise<never> {
  if (offlineCharge) {
    await prisma.paymentAttempt
      .updateMany({
        where: { id: attemptId, status: PaymentAttemptStatus.PENDING },
        data: {
          status: PaymentAttemptStatus.FAILED,
          failureReason: OFFLINE_ATTEMPT_FAILURE_REASON,
        },
      })
      .catch(() => undefined);
  }

  throw error;
}
