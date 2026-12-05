import { NotFoundException } from '@nestjs/common';
import type { BillStatus } from '@prisma/client';
import { Prisma } from '@prisma/client';

export type LockedBill = {
  id: string;
  status: BillStatus;
  tableSessionId: string;
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  remainingAmount: Prisma.Decimal;
  hasActiveDiscounts: boolean;
};

type LockedBillRow = {
  id: string;
  status: BillStatus;
  tableSessionId: string;
  subtotalAmount: string;
  discountAmount: string;
  tipAmount: string;
  totalAmount: string;
  remainingAmount: string;
  hasActiveDiscounts: boolean;
};

export async function lockBill(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 FROM bills WHERE id = ${billId}::uuid FOR NO KEY UPDATE`,
  );
}

export async function lockAndReadBill(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<LockedBill> {
  const [row] = await tx.$queryRaw<LockedBillRow[]>(
    Prisma.sql`
      SELECT
        id::text AS id,
        status::text AS status,
        table_session_id::text AS "tableSessionId",
        subtotal_amount::text AS "subtotalAmount",
        discount_amount::text AS "discountAmount",
        tip_amount::text AS "tipAmount",
        total_amount::text AS "totalAmount",
        remaining_amount::text AS "remainingAmount",
        EXISTS (
          SELECT 1 FROM bill_discounts d
          WHERE d.bill_id = bills.id AND d.voided_at IS NULL
        ) AS "hasActiveDiscounts"
      FROM bills
      WHERE id = ${billId}::uuid
      FOR NO KEY UPDATE
    `,
  );

  if (!row) {
    throw new NotFoundException({
      code: 'BILL_NOT_FOUND',
      message: 'La cuenta indicada no existe.',
    });
  }

  return {
    id: row.id,
    status: row.status,
    tableSessionId: row.tableSessionId,
    subtotalAmount: new Prisma.Decimal(row.subtotalAmount),
    discountAmount: new Prisma.Decimal(row.discountAmount),
    tipAmount: new Prisma.Decimal(row.tipAmount),
    totalAmount: new Prisma.Decimal(row.totalAmount),
    remainingAmount: new Prisma.Decimal(row.remainingAmount),
    hasActiveDiscounts: row.hasActiveDiscounts,
  };
}
