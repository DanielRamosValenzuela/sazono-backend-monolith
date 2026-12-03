import {
  OrderStatus,
  PaymentAttemptStatus,
  type Prisma,
} from '@prisma/client';

const UNPAID_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

const OFFLINE_PAYMENT_PROVIDER = 'MANUAL';

export async function cancelUnpaidSessionOrders(
  tx: Prisma.TransactionClient,
  tableSessionId: string,
): Promise<void> {
  await tx.paymentAttempt.updateMany({
    where: {
      status: PaymentAttemptStatus.PENDING,
      provider: OFFLINE_PAYMENT_PROVIDER,
      order: {
        tableSessionId,
        status: { in: UNPAID_ORDER_STATUSES },
      },
    },
    data: {
      status: PaymentAttemptStatus.FAILED,
      failureReason: 'Mesa cerrada',
    },
  });

  await tx.order.updateMany({
    where: { tableSessionId, status: { in: UNPAID_ORDER_STATUSES } },
    data: { status: OrderStatus.CANCELLED },
  });
}
