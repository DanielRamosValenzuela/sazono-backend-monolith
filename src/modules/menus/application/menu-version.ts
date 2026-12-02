import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { acquireMenuLock } from './acquire-menu-lock';

export async function nextMenuVersion(
  tx: Prisma.TransactionClient,
  branchId: string,
): Promise<number> {
  await acquireMenuLock(tx, `menu-version:${branchId}`);

  const latestMenu = await tx.menu.findFirst({
    where: { branchId },
    orderBy: { version: 'desc' },
    select: { version: true },
  });

  return (latestMenu?.version ?? 0) + 1;
}

export function menuVersionConflict(error: unknown): unknown {
  return error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
    ? new ConflictException(
        'Otra persona creó una carta al mismo tiempo. Intenta de nuevo.',
      )
    : error;
}
