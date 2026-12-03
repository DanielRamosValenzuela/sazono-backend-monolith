import {
  ConflictException,
  type HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const BILL_BUSY_CODE = 'BILL_BUSY';
export const SERVER_BUSY_CODE = 'SERVER_BUSY';

const LOCK_FAILURE_PATTERN = /40P01|55P03|deadlock detected/i;

function describeError(error: Prisma.PrismaClientKnownRequestError): string {
  return `${error.message} ${JSON.stringify(error.meta ?? {})}`;
}

export function toBillLockConflictException(
  error: unknown,
): HttpException | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return null;
  }

  if (error.code === 'P2028') {
    return new ServiceUnavailableException({
      message: 'El servidor está ocupado. Intenta de nuevo en unos segundos.',
      code: SERVER_BUSY_CODE,
    });
  }

  const isLockFailure =
    error.code === 'P2034' ||
    (error.code === 'P2010' && LOCK_FAILURE_PATTERN.test(describeError(error)));

  return isLockFailure
    ? new ConflictException({
        message:
          'Otra persona está modificando la cuenta en este momento. Intenta de nuevo.',
        code: BILL_BUSY_CODE,
      })
    : null;
}

export async function mapBillLockConflict<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw toBillLockConflictException(error) ?? error;
  }
}
