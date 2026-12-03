import { ConflictException } from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  StationTicketStatus,
} from '@prisma/client';
import { lockBill } from '../../billing/application/lock-bill';
import { refreshBillDiscounts } from '../../billing/application/refresh-bill-discounts';
import { computeBillTotals } from '../../billing/domain/tax-policy';
import { assertNoActiveTerminalCharge } from '../../payments/application/assert-no-active-terminal-charge';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import {
  IN_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../domain/order-status-groups';

export const REFUND_REQUIRED_CODE = 'REFUND_REQUIRED';

export const refundRequiredBody = (billId: string) => ({
  message:
    'Esta orden ya está pagada y no se puede anular desde aquí. Un administrador o cajero debe reembolsar el pago desde el detalle de la cuenta (Reportes, Pagos); después de reembolsar toda la orden puedes anularla para que cocina deje de prepararla.',
  code: REFUND_REQUIRED_CODE,
  billId,
});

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
    await voidOrderCharge(tx, order.billId, orderItemIds);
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

async function voidOrderCharge(
  tx: Prisma.TransactionClient,
  billId: string,
  orderItemIds: string[],
): Promise<void> {
  await tx.billItem.updateMany({
    where: {
      billId,
      orderItemId: { in: orderItemIds },
      status: BillItemStatus.OPEN,
    },
    data: { status: BillItemStatus.VOID },
  });

  const bill = await tx.bill.findUniqueOrThrow({ where: { id: billId } });

  const openBillItems = await tx.billItem.findMany({
    where: { billId, status: BillItemStatus.OPEN },
    select: { totalPrice: true },
  });

  const subtotalAmount = openBillItems.reduce(
    (total, item) => total.add(item.totalPrice),
    new Prisma.Decimal(0),
  );
  const discountAmount = await refreshBillDiscounts(tx, bill.id);
  const { taxAmount, totalAmount } = computeBillTotals(
    subtotalAmount,
    bill.tipAmount,
    discountAmount,
  );
  const paidAmount = bill.totalAmount.sub(bill.remainingAmount);
  const remainingAmount = totalAmount.sub(paidAmount);

  if (remainingAmount.lt(0)) {
    throw new ConflictException(refundRequiredBody(billId));
  }

  const keepsStatus =
    bill.status === BillStatus.ABANDONED || bill.status === BillStatus.VOID;
  const status = keepsStatus
    ? bill.status
    : paidAmount.lte(0)
      ? BillStatus.OPEN
      : remainingAmount.lte(0)
        ? BillStatus.PAID
        : BillStatus.PARTIALLY_PAID;

  await tx.bill.update({
    where: { id: bill.id },
    data: {
      subtotalAmount,
      discountAmount,
      taxAmount,
      totalAmount,
      remainingAmount,
      status,
    },
  });

  await reconcileBillSplit(tx, bill.id);
}
