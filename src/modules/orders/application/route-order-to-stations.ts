import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';

export type RoutableOrderItem = {
  orderItemId: string;
  preparationStationId: string;
  quantity: number;
};
export async function routeOrderToStations(
  tx: Prisma.TransactionClient,
  order: { id: string; branchId: string },
  orderItems: RoutableOrderItem[],
): Promise<string[]> {
  const itemsByStation = new Map<string, RoutableOrderItem[]>();

  for (const item of orderItems) {
    const stationItems = itemsByStation.get(item.preparationStationId) ?? [];
    stationItems.push(item);
    itemsByStation.set(item.preparationStationId, stationItems);
  }

  const sentAt = new Date();
  const baseTime = sentAt.getTime();
  const tickets = [...itemsByStation].map(
    ([preparationStationId, stationItems]) => ({
      id: randomUUID(),
      preparationStationId,
      stationItems,
    }),
  );
  let itemIndex = 0;

  await tx.stationTicket.createMany({
    data: tickets.map((ticket, index) => ({
      id: ticket.id,
      orderId: order.id,
      branchId: order.branchId,
      preparationStationId: ticket.preparationStationId,
      sentAt,
      createdAt: new Date(baseTime + index),
    })),
  });
  await tx.stationTicketItem.createMany({
    data: tickets.flatMap((ticket) =>
      ticket.stationItems.map((item) => ({
        stationTicketId: ticket.id,
        orderItemId: item.orderItemId,
        quantity: item.quantity,
        createdAt: new Date(baseTime + itemIndex++),
      })),
    ),
  });

  return tickets.map((ticket) => ticket.id);
}
