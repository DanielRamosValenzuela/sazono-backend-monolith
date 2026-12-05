import { Prisma } from '@prisma/client';

const MISSING_TABLE_MARKERS = ['42P01', 'does not exist'];

function serialize(error: Prisma.PrismaClientKnownRequestError): string {
  try {
    return `${JSON.stringify(error.meta ?? {})} ${error.message}`;
  } catch {
    return error.message;
  }
}

export function isMissingTableError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }

  if (error.code === 'P2021') {
    return true;
  }

  if (error.code !== 'P2010') {
    return false;
  }

  const text = serialize(error);

  return MISSING_TABLE_MARKERS.some((marker) => text.includes(marker));
}
