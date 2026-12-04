import { ConflictException } from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  PaymentAttemptStatus,
  type PaymentPolicy,
  Prisma,
} from '@prisma/client';
import { BILL_BUSY_CODE } from '../../billing/application/map-bill-lock-conflict';
import {
  assertNoActiveCharge,
  type BillContext,
  lockBillContext,
} from '../../billing/application/lock-bill-context';
import { cancelOrdersInTx } from '../../orders/application/cancel-order-in-tx';
import {
  PRE_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../../orders/domain/order-status-groups';

export type SessionLiveOrder = {
  id: string;
  billId: string;
  status: OrderStatus;
  paymentPolicy: PaymentPolicy;
  orderItems: Array<{
    id: string;
    nameSnapshot: string;
    status: OrderItemStatus;
  }>;
};

export const ORDERS_NOT_DELIVERED_CODE = 'ORDERS_NOT_DELIVERED';

const OFFLINE_PAYMENT_PROVIDER = 'MANUAL';

export function findLiveSessionOrders(
  tx: Prisma.TransactionClient,
  tableSessionId: string,
): Promise<SessionLiveOrder[]> {
  return tx.order.findMany({
    where: {
      tableSessionId,
      status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
    },
    select: {
      id: true,
      billId: true,
      status: true,
      paymentPolicy: true,
      orderItems: { select: { id: true, nameSnapshot: true, status: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
}

export function ordersInKitchen(
  orders: SessionLiveOrder[],
): SessionLiveOrder[] {
  return orders.filter(
    (order) => !PRE_PRODUCTION_ORDER_STATUSES.includes(order.status),
  );
}

export function kitchenItemNames(orders: SessionLiveOrder[]): string[] {
  const names = ordersInKitchen(orders).flatMap((order) =>
    order.orderItems
      .filter((item) => item.status !== OrderItemStatus.CANCELLED)
      .map((item) => item.nameSnapshot),
  );

  return [...new Set(names)];
}

export async function settleLiveSessionOrders(
  tx: Prisma.TransactionClient,
  orders: SessionLiveOrder[],
  options: {
    cancelNotStarted: boolean;
    reason: string | null;
    actorStaffUserId: string | null;
    bill?: BillContext;
  },
): Promise<void> {
  const unpaidIds = orders
    .filter((order) => PRE_PRODUCTION_ORDER_STATUSES.includes(order.status))
    .map((order) => order.id);

  if (unpaidIds.length > 0) {
    const locked = await tx.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT id FROM orders WHERE id = ANY(${unpaidIds}::uuid[]) FOR UPDATE SKIP LOCKED`,
    );

    if (locked.length < unpaidIds.length) {
      throw new ConflictException({
        message:
          'Hay un pago en curso sobre esta mesa. Espera unos segundos e intenta de nuevo.',
        code: BILL_BUSY_CODE,
      });
    }

    await tx.paymentAttempt.updateMany({
      where: {
        orderId: { in: unpaidIds },
        status: PaymentAttemptStatus.PENDING,
        provider: OFFLINE_PAYMENT_PROVIDER,
      },
      data: {
        status: PaymentAttemptStatus.FAILED,
        failureReason: 'Mesa cerrada',
      },
    });
    await tx.order.updateMany({
      where: {
        id: { in: unpaidIds },
        status: { in: PRE_PRODUCTION_ORDER_STATUSES },
      },
      data: { status: OrderStatus.CANCELLED },
    });
    await tx.orderItem.updateMany({
      where: { orderId: { in: unpaidIds } },
      data: { status: OrderItemStatus.CANCELLED },
    });
  }

  const inKitchen = ordersInKitchen(orders);
  const cancelIds = new Set(
    options.cancelNotStarted
      ? inKitchen
          .filter((order) =>
            QUEUED_NOT_STARTED_ORDER_STATUSES.includes(order.status),
          )
          .map((order) => order.id)
      : [],
  );
  const toCancel = inKitchen.filter((order) => cancelIds.has(order.id));
  const producedIds = inKitchen
    .filter((order) => !cancelIds.has(order.id))
    .map((order) => order.id);

  if (toCancel.length > 0) {
    const bill =
      options.bill ?? (await lockBillContext(tx, toCancel[0].billId));

    assertNoActiveCharge(bill);

    await cancelOrdersInTx(
      tx,
      bill,
      toCancel,
      options.reason,
      options.actorStaffUserId,
    );
  }

  if (producedIds.length > 0) {
    await tx.order.updateMany({
      where: {
        id: { in: producedIds },
        status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
      },
      data: { status: OrderStatus.DELIVERED },
    });
    await tx.orderItem.updateMany({
      where: {
        orderId: { in: producedIds },
        status: { not: OrderItemStatus.CANCELLED },
      },
      data: { status: OrderItemStatus.DELIVERED },
    });
  }
}
