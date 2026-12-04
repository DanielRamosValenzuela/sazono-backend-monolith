import { ConflictException } from '@nestjs/common';
import {
  BillItemStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  StationTicketStatus,
} from '@prisma/client';
import { Prisma } from '@prisma/client';
import {
  assertNoActiveCharge,
  type BillContext,
  lockBillContext,
} from '../../billing/application/lock-bill-context';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import {
  IN_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../domain/order-status-groups';
import {
  type BillLineRow,
  REFUND_REQUIRED_CODE,
  readBillLines,
  refundRequiredBody,
  voidOrderItemsFromBill,
} from './void-order-items-from-bill';

export { REFUND_REQUIRED_CODE, refundRequiredBody };

export type CancellableOrder = {
  id: string;
  billId: string;
  paymentPolicy: PaymentPolicy;
  orderItems: Array<{ id: string }>;
};

const CANCELLABLE_STATUSES: OrderStatus[] = [
  ...QUEUED_NOT_STARTED_ORDER_STATUSES,
  ...IN_PRODUCTION_ORDER_STATUSES,
];

function checkRefundRules(
  order: CancellableOrder,
  lines: BillLineRow[],
): boolean {
  const itemIds = new Set(order.orderItems.map((item) => item.id));
  const orderLines = lines.filter(
    (line) => line.orderItemId !== null && itemIds.has(line.orderItemId),
  );
  const openLines = orderLines.filter(
    (line) => line.status === BillItemStatus.OPEN,
  );
  const hasRefunds = orderLines.some((line) => line.refundedQuantity > 0);
  const fullyRefunded =
    openLines.length > 0 &&
    openLines.every((line) => line.refundedQuantity >= line.quantity);

  if (hasRefunds && !fullyRefunded) {
    throw new ConflictException({
      message: 'La orden tiene productos reembolsados y no se puede anular.',
      code: 'ORDER_HAS_REFUNDED_ITEMS',
    });
  }

  if (!hasRefunds && order.paymentPolicy === PaymentPolicy.PREPAID) {
    throw new ConflictException(refundRequiredBody(order.billId));
  }

  return fullyRefunded;
}

async function cancelKitchenRows(
  tx: Prisma.TransactionClient,
  orderIds: string[],
  orderItemIds: string[],
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    WITH cancelled_tickets AS (
      UPDATE station_tickets
      SET status = ${StationTicketStatus.CANCELLED}::"StationTicketStatus", updated_at = now()
      WHERE order_id = ANY(${orderIds}::uuid[])
        AND status <> ${StationTicketStatus.CANCELLED}::"StationTicketStatus"
    ), cancelled_ticket_items AS (
      UPDATE station_ticket_items
      SET status = ${OrderItemStatus.CANCELLED}::"OrderItemStatus", updated_at = now()
      WHERE order_item_id = ANY(${orderItemIds}::uuid[])
    )
    UPDATE order_items
    SET status = ${OrderItemStatus.CANCELLED}::"OrderItemStatus", updated_at = now()
    WHERE order_id = ANY(${orderIds}::uuid[])
  `);
}

export async function cancelOrdersInTx(
  tx: Prisma.TransactionClient,
  bill: BillContext,
  orders: CancellableOrder[],
  reason: string | null,
  actorStaffUserId: string | null,
): Promise<void> {
  if (orders.length === 0) {
    return;
  }

  if (orders.some((order) => order.billId !== bill.id)) {
    throw new Error('Las órdenes a anular deben pertenecer a la cuenta dada.');
  }

  const lines = await readBillLines(tx, bill.id);
  const toVoid = orders.filter((order) => !checkRefundRules(order, lines));
  const orderIds = orders.map((order) => order.id);
  const orderItemIds = orders.flatMap((order) =>
    order.orderItems.map((item) => item.id),
  );

  const claim = await tx.order.updateMany({
    where: { id: { in: orderIds }, status: { in: CANCELLABLE_STATUSES } },
    data: {
      status: OrderStatus.CANCELLED,
      ...(reason ? { notes: reason } : {}),
    },
  });

  if (claim.count !== orders.length) {
    throw new ConflictException(
      'La orden indicada ya fue entregada o cancelada.',
    );
  }

  if (toVoid.length > 0) {
    await voidOrderItemsFromBill(
      tx,
      bill.id,
      toVoid.flatMap((order) => order.orderItems.map((item) => item.id)),
      { bill, lines },
    );
  }

  await voidStationTicketPrint(tx, { orderIds }, { reason, actorStaffUserId });

  await cancelKitchenRows(tx, orderIds, orderItemIds);
}

export async function cancelOrderInTx(
  tx: Prisma.TransactionClient,
  order: CancellableOrder,
  reason: string | null,
  actorStaffUserId: string | null,
): Promise<void> {
  const bill = await lockBillContext(tx, order.billId);

  assertNoActiveCharge(bill);

  await cancelOrdersInTx(tx, bill, [order], reason, actorStaffUserId);
}
