import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { buildOrderItemModifierRows } from './order-item-modifier-rows';
import type { OrderableMenuItem } from './orderable-menu-item-resolver.service';

export type InsertedOrderItem = OrderableMenuItem & { orderItemId: string };

export async function insertOrderItems(
  tx: Prisma.TransactionClient,
  orderId: string,
  items: OrderableMenuItem[],
): Promise<InsertedOrderItem[]> {
  const baseTime = Date.now();
  const inserted = items.map((item) => ({
    ...item,
    orderItemId: randomUUID(),
  }));

  await tx.orderItem.createMany({
    data: inserted.map((item, index) => ({
      id: item.orderItemId,
      orderId,
      menuItemId: item.menuItemId,
      menuCategoryId: item.menuCategoryId,
      preparationStationId: item.preparationStationId,
      nameSnapshot: item.name,
      categoryPathSnapshot: item.categoryPath,
      priceSnapshot: item.price,
      quantity: item.quantity,
      notes: item.notes,
      createdAt: new Date(baseTime + index),
    })),
  });

  const modifierRows = inserted.flatMap((item) =>
    buildOrderItemModifierRows(item.modifiers).map((row) => ({
      ...row,
      orderItemId: item.orderItemId,
    })),
  );

  if (modifierRows.length > 0) {
    await tx.orderItemModifier.createMany({ data: modifierRows });
  }

  return inserted;
}
