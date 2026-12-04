import { Prisma } from '@prisma/client';
import { enqueueBoletaForPaidBill } from '../../billing/application/enqueue-boleta';
import {
  OrderItemStatus,
  OrderStatus,
  TableSessionStatus,
} from '@prisma/client';

export async function settleBillIfFullyPaid(
  tx: Prisma.TransactionClient,
  bill: { id: string; tableSessionId: string },
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`
      WITH delivered_items AS (
        UPDATE order_items oi
        SET status = ${OrderItemStatus.DELIVERED}::"OrderItemStatus",
            updated_at = now()
        FROM orders o
        WHERE oi.order_id = o.id
          AND o.bill_id = ${bill.id}::uuid
          AND o.status = ${OrderStatus.READY}::"OrderStatus"
          AND oi.status <> ${OrderItemStatus.CANCELLED}::"OrderItemStatus"
        RETURNING oi.id
      ), delivered_orders AS (
        UPDATE orders
        SET status = ${OrderStatus.DELIVERED}::"OrderStatus",
            updated_at = now()
        WHERE bill_id = ${bill.id}::uuid
          AND status = ${OrderStatus.READY}::"OrderStatus"
        RETURNING id
      )
      UPDATE table_sessions
      SET status = ${TableSessionStatus.PAYMENT_COMPLETED}::"TableSessionStatus",
          updated_at = now()
      WHERE id = ${bill.tableSessionId}::uuid
        AND status = ${TableSessionStatus.OPEN}::"TableSessionStatus"
    `,
  );
  await enqueueBoletaForPaidBill(tx, bill.id);
}
