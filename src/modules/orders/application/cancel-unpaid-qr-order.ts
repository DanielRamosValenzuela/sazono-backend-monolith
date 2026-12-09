import type { Prisma } from '@prisma/client';
import {
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentAttemptStatus,
  TableSessionOpenedBySource,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import { lockBill } from '../../billing/application/lock-bill';

export const UNPAID_QR_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

export const QR_ORDER_CANCELLED_BY_DINER_REASON = 'qr-order-cancelled';
export const QR_ORDER_EXPIRED_REASON = 'qr-order-expired';
export const QR_PENDING_ATTEMPT_GRACE_MS = 60 * 60_000;

export const QR_ORDER_CANCEL_SELECT = {
  id: true,
  billId: true,
  tableSessionId: true,
  branchId: true,
  branch: { select: { restaurantId: true } },
} satisfies Prisma.OrderSelect;

export function recordQrOrderCancelled(
  auditService: AuditService,
  tx: Prisma.TransactionClient,
  order: {
    id: string;
    billId: string;
    branchId: string;
    branch: { restaurantId: string };
  },
  by: 'DINER' | 'EXPIRY',
): Promise<void> {
  return auditService.record(tx, {
    restaurantId: order.branch.restaurantId,
    branchId: order.branchId,
    actorStaffUserId: null,
    actorRole: null,
    action: 'ORDER_CANCELLED',
    entityType: 'Order',
    entityId: order.id,
    before: { billId: order.billId },
    after: { status: OrderStatus.CANCELLED, by },
  });
}

export type CancelUnpaidQrOrderResult =
  'CANCELLED' | 'NOT_UNPAID' | 'PAYMENT_IN_PROGRESS';

export async function cancelUnpaidQrOrder(
  tx: Prisma.TransactionClient,
  order: { id: string; billId: string; tableSessionId: string },
  reason: string,
  now: Date = new Date(),
): Promise<CancelUnpaidQrOrderResult> {
  await lockBill(tx, order.billId);

  const paymentInProgress = await tx.paymentAttempt.findFirst({
    where: {
      orderId: order.id,
      status: PaymentAttemptStatus.PENDING,
      createdAt: { gt: new Date(now.getTime() - QR_PENDING_ATTEMPT_GRACE_MS) },
    },
    select: { id: true },
  });

  if (paymentInProgress) {
    return 'PAYMENT_IN_PROGRESS';
  }

  const claim = await tx.order.updateMany({
    where: { id: order.id, status: { in: UNPAID_QR_ORDER_STATUSES } },
    data: { status: OrderStatus.CANCELLED },
  });

  if (claim.count === 0) {
    return 'NOT_UNPAID';
  }

  await tx.orderItem.updateMany({
    where: { orderId: order.id },
    data: { status: OrderItemStatus.CANCELLED },
  });

  const session = await tx.tableSession.findUnique({
    where: { id: order.tableSessionId },
    select: {
      id: true,
      tableId: true,
      status: true,
      isCounter: true,
      openedBySource: true,
      bill: { select: { id: true, status: true, totalAmount: true } },
    },
  });

  if (
    !session ||
    session.isCounter ||
    session.status !== TableSessionStatus.OPEN ||
    session.openedBySource !== TableSessionOpenedBySource.QR ||
    !session.bill ||
    session.bill.status !== BillStatus.OPEN ||
    !session.bill.totalAmount.eq(0)
  ) {
    return 'CANCELLED';
  }

  const liveOrders = await tx.order.count({
    where: {
      tableSessionId: session.id,
      status: { not: OrderStatus.CANCELLED },
    },
  });

  if (liveOrders > 0) {
    return 'CANCELLED';
  }

  await tx.tableSession.update({
    where: { id: session.id },
    data: {
      status: TableSessionStatus.CLOSED,
      closeReason: reason,
      closedAt: now,
    },
  });
  await tx.bill.update({
    where: { id: session.bill.id },
    data: { status: BillStatus.VOID, closeReason: reason, closedAt: now },
  });
  await tx.table.update({
    where: { id: session.tableId },
    data: { status: TableStatus.AVAILABLE },
  });

  return 'CANCELLED';
}
