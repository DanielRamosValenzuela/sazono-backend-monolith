import { ConflictException, HttpException, type Logger } from '@nestjs/common';
import { PaymentAttemptStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { ApprovedChargeCompensationService } from './approved-charge-compensation.service';
import type {
  ChargePaymentCheckout,
  ChargePaymentResult,
} from './charge-payment.service';

const MAX_FAILURE_REASON_LENGTH = 250;
const TRANSACTION_BUSY_PRISMA_CODES = ['P2028', 'P2034'];

export function mapPaymentTransactionError(error: unknown): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    TRANSACTION_BUSY_PRISMA_CODES.includes(error.code)
  ) {
    return new ConflictException({
      message:
        'La cuenta está procesando otro pago. Intenta de nuevo en unos segundos.',
      code: 'PAYMENT_BUSY',
    });
  }

  return error;
}

export type ReleaseFailedAttemptCompensation = {
  service: ApprovedChargeCompensationService;
  billId: string;
  restaurantId: string;
  amount: Prisma.Decimal;
  currency: string;
};

export type ReleaseFailedAttemptInput = {
  attemptId: string;
  offlineProvider: string;
  checkout: ChargePaymentCheckout | undefined;
  charge: ChargePaymentResult | undefined;
  error: unknown;
  logger: Logger;
  compensation?: ReleaseFailedAttemptCompensation;
};

export function describeFailure(error: unknown): string {
  const message =
    error instanceof HttpException || error instanceof Error
      ? error.message
      : 'Error al registrar el pago.';

  return message.slice(0, MAX_FAILURE_REASON_LENGTH);
}

export async function releaseFailedAttempt(
  prisma: PrismaService,
  input: ReleaseFailedAttemptInput,
): Promise<void> {
  const { attemptId, offlineProvider, checkout, charge, logger, compensation } =
    input;

  const offlineOrNothingCharged =
    charge === undefined
      ? checkout === undefined
      : charge.kind === 'SETTLED' && charge.providerName === offlineProvider;
  const gatewayMayHaveCharged =
    charge === undefined
      ? checkout !== undefined
      : charge.kind === 'SETTLED' &&
        charge.approved &&
        charge.providerName !== offlineProvider;

  if (gatewayMayHaveCharged) {
    if (compensation && charge?.kind === 'SETTLED') {
      await compensation.service.execute({
        attemptId,
        billId: compensation.billId,
        restaurantId: compensation.restaurantId,
        amount: compensation.amount,
        currency: compensation.currency,
        charge,
        error: input.error,
      });

      return;
    }

    logger.error(
      `El intento de pago ${attemptId} pudo cobrarse en la pasarela pero no se registro. Requiere revision manual.`,
      input.error instanceof Error ? input.error.stack : String(input.error),
    );

    return;
  }

  if (!offlineOrNothingCharged) {
    return;
  }

  try {
    await prisma.paymentAttempt.updateMany({
      where: {
        id: attemptId,
        status: PaymentAttemptStatus.PENDING,
        provider: offlineProvider,
      },
      data: {
        status: PaymentAttemptStatus.FAILED,
        failureReason: describeFailure(input.error),
      },
    });
  } catch (cleanupError) {
    logger.error(
      `No se pudo marcar como fallido el intento de pago ${attemptId}.`,
      cleanupError instanceof Error ? cleanupError.stack : String(cleanupError),
    );
  }
}
