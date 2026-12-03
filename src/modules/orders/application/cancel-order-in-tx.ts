import { ConflictException } from '@nestjs/common';
import {
  BillItemStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  StationTicketStatus,
} from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { lockBill } from '../../billing/application/lock-bill';
import { assertNoActiveTerminalCharge } from '../../payments/application/assert-no-active-terminal-charge';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import {
  IN_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../domain/order-status-groups';
import {
  REFUND_REQUIRED_CODE,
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

export async function cancelOrderInTx(
  tx: Prisma.TransactionClient,
  order: CancellableOrder,
  reason: string | null,
  actorStaffUserId: string | null,
): Promise<void> {
  await lockBill(tx, order.billId);
  await assertNoActiveTerminalCharge(tx, order.billId);

  const orderItemIds = order.orderItems.map((item) => item.id);

  const billLines = await tx.billItem.findMany({
    where: { billId: order.billId, orderItemId: { in: orderItemIds } },
    select: { status: true, quantity: true, refundedQuantity: true },
  });
  const openLines = billLines.filter(
    (line) => line.status === BillItemStatus.OPEN,
  );
  const hasRefunds = billLines.some((line) => line.refundedQuantity > 0);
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

  const claim = await tx.order.updateMany({
    where: { id: order.id, status: { in: CANCELLABLE_STATUSES } },
    data: {
      status: OrderStatus.CANCELLED,
      ...(reason ? { notes: reason } : {}),
    },
  });

  if (claim.count === 0) {
    throw new ConflictException(
      'La orden indicada ya fue entregada o cancelada.',
    );
  }

  if (!fullyRefunded) {
    await voidOrderItemsFromBill(tx, order.billId, orderItemIds);
  }

  await voidStationTicketPrint(
    tx,
    { orderId: order.id },
    { reason, actorStaffUserId },
  );

  await tx.stationTicket.updateMany({
    where: {
      orderId: order.id,
      status: { not: StationTicketStatus.CANCELLED },
    },
    data: { status: StationTicketStatus.CANCELLED },
  });

  await tx.stationTicketItem.updateMany({
    where: { orderItemId: { in: orderItemIds } },
    data: { status: OrderItemStatus.CANCELLED },
  });

  await tx.orderItem.updateMany({
    where: { orderId: order.id },
    data: { status: OrderItemStatus.CANCELLED },
  });
}
