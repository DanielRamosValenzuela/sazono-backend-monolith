import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ACTIVE_SPLIT_STATUSES } from './reconcile-bill-split';

export async function assertSplitAllowsPartialPayment(
  prisma: Pick<PrismaService, 'billSplit'>,
  billId: string,
  amount: Prisma.Decimal,
  remainingAmount: Prisma.Decimal,
): Promise<void> {
  if (amount.gte(remainingAmount)) {
    return;
  }

  const active = await prisma.billSplit.findFirst({
    where: { billId, status: { in: ACTIVE_SPLIT_STATUSES } },
    select: { id: true },
  });

  if (active) {
    throw new ConflictException({
      message:
        'La cuenta tiene una división activa. Paga tu parte desde tu enlace o paga el total de la cuenta.',
      code: 'SPLIT_ACTIVE_PARTIAL_BLOCKED',
    });
  }
}
