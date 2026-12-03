import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TableStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';

export const QR_TABLE_UNAVAILABLE_MESSAGE =
  'El QR indicado no esta disponible.';

export const findActiveQrSession = async <T extends Prisma.TableSessionSelect>(
  prisma: PrismaService,
  qrToken: string,
  select: T,
): Promise<Prisma.TableSessionGetPayload<{ select: T }> | null> => {
  const tableFilter = {
    qrToken,
    isVirtual: false,
    status: { not: TableStatus.DISABLED },
  };

  const session = await prisma.tableSession.findFirst({
    where: {
      status: { in: ACTIVE_TABLE_SESSION_STATUSES },
      table: tableFilter,
    },
    select,
    relationLoadStrategy: 'join',
  });

  if (session) {
    return session;
  }

  const table = await prisma.table.findFirst({
    where: tableFilter,
    select: { id: true },
  });

  if (!table) {
    throw new NotFoundException(QR_TABLE_UNAVAILABLE_MESSAGE);
  }

  return null;
};
