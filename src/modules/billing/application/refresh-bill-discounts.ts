import { BillItemStatus, Prisma, type BillDiscount } from '@prisma/client';
import { computeDiscounts } from '../domain/discount-policy';

const ZERO = new Prisma.Decimal(0);

export type RefreshableBillItem = {
  id: string;
  totalPrice: Prisma.Decimal;
  status: BillItemStatus;
  discountAmount: Prisma.Decimal;
};

export type RefreshPreloaded = {
  active: BillDiscount[];
  items: RefreshableBillItem[];
};

export async function refreshBillDiscounts(
  tx: Prisma.TransactionClient,
  billId: string,
  options: {
    resetWhenEmpty?: boolean;
    preloaded?: RefreshPreloaded;
    batchItemUpdates?: boolean;
  } = {},
): Promise<Prisma.Decimal> {
  const active =
    options.preloaded?.active ??
    (await tx.billDiscount.findMany({
      where: { billId, voidedAt: null },
      orderBy: { createdAt: 'asc' },
    }));

  if (active.length === 0) {
    if (options.resetWhenEmpty) {
      await tx.billItem.updateMany({
        where: { billId, discountAmount: { gt: 0 } },
        data: { discountAmount: ZERO },
      });
    }

    return ZERO;
  }

  const items =
    options.preloaded?.items ??
    (await tx.billItem.findMany({
      where: { billId },
      select: {
        id: true,
        totalPrice: true,
        status: true,
        discountAmount: true,
      },
    }));
  const openItems = items.filter((item) => item.status === BillItemStatus.OPEN);
  const openIds = new Set(openItems.map((item) => item.id));
  const now = new Date();
  const orphans = active.filter(
    (d) => d.billItemId && !openIds.has(d.billItemId),
  );

  for (const orphan of orphans) {
    await tx.billDiscount.update({
      where: { id: orphan.id },
      data: {
        voidedAt: now,
        voidedByStaffUserId: orphan.appliedByStaffUserId,
        voidReason: 'LINE_VOIDED',
        amount: ZERO,
      },
    });
    await tx.auditLog.create({
      data: {
        restaurantId: orphan.restaurantId,
        branchId: orphan.branchId,
        action: 'DISCOUNT_RECALCULATED',
        entityType: 'BillDiscount',
        entityId: orphan.id,
        before: { amount: orphan.amount.toString() },
        after: { amount: '0', voidReason: 'LINE_VOIDED' },
      },
    });
  }

  const live = active.filter((d) => !orphans.includes(d));
  const computed = computeDiscounts({
    lines: openItems.map((item) => ({
      billItemId: item.id,
      totalPrice: item.totalPrice,
    })),
    discounts: live.map((d) => ({
      id: d.id,
      billItemId: d.billItemId,
      type: d.type,
      value: d.value,
    })),
  });

  for (const discount of live) {
    const amount = computed.itemAmounts.get(discount.id) ?? ZERO;

    if (!amount.eq(discount.amount)) {
      await tx.billDiscount.update({
        where: { id: discount.id },
        data: { amount },
      });
      await tx.auditLog.create({
        data: {
          restaurantId: discount.restaurantId,
          branchId: discount.branchId,
          action: 'DISCOUNT_RECALCULATED',
          entityType: 'BillDiscount',
          entityId: discount.id,
          before: { amount: discount.amount.toString() },
          after: { amount: amount.toString() },
        },
      });
    }
  }

  const changedItems = items.flatMap((item) => {
    const allocation = computed.lineAllocation.get(item.id) ?? ZERO;

    return allocation.eq(item.discountAmount)
      ? []
      : [{ id: item.id, allocation }];
  });

  if (options.batchItemUpdates && changedItems.length > 0) {
    await tx.$executeRaw(
      Prisma.sql`
        UPDATE bill_items AS bi
        SET discount_amount = v.amount,
            updated_at = now()
        FROM (
          VALUES ${Prisma.join(
            changedItems.map(
              (item) =>
                Prisma.sql`(${item.id}::uuid, ${item.allocation.toString()}::numeric)`,
            ),
          )}
        ) AS v(id, amount)
        WHERE bi.id = v.id
      `,
    );
  } else {
    for (const item of changedItems) {
      await tx.billItem.update({
        where: { id: item.id },
        data: { discountAmount: item.allocation },
      });
    }
  }

  return computed.totalDiscount;
}
