import { NotFoundException } from '@nestjs/common';
import {
  type BillStatus,
  Prisma,
  type TerminalChargeStatus,
} from '@prisma/client';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';
import { throwActiveChargeConflict } from '../../payments/application/assert-no-active-terminal-charge';
import { ACTIVE_SPLIT_STATUSES } from '../../payments/application/reconcile-bill-split';

export type BillContext = {
  id: string;
  status: BillStatus;
  tipAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  remainingAmount: Prisma.Decimal;
  activeChargeStatus: TerminalChargeStatus | null;
  hasActiveDiscounts: boolean;
  hasActiveSplit: boolean;
};

type BillContextRow = {
  id: string;
  status: BillStatus;
  tipAmount: string;
  totalAmount: string;
  remainingAmount: string;
  activeChargeStatus: TerminalChargeStatus | null;
  hasActiveDiscounts: boolean;
  hasActiveSplit: boolean;
};

export async function lockBillContext(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<BillContext> {
  const [row] = await tx.$queryRaw<BillContextRow[]>(
    Prisma.sql`
      SELECT
        b.id::text AS id,
        b.status::text AS status,
        b.tip_amount::text AS "tipAmount",
        b.total_amount::text AS "totalAmount",
        b.remaining_amount::text AS "remainingAmount",
        (
          SELECT c.status::text FROM terminal_charges c
          WHERE c.bill_id = b.id AND c.status::text = ANY(${ACTIVE_CHARGE_STATUSES}::text[])
          LIMIT 1
        ) AS "activeChargeStatus",
        EXISTS (
          SELECT 1 FROM bill_discounts d
          WHERE d.bill_id = b.id AND d.voided_at IS NULL
        ) AS "hasActiveDiscounts",
        EXISTS (
          SELECT 1 FROM bill_splits s
          WHERE s.bill_id = b.id AND s.status::text = ANY(${ACTIVE_SPLIT_STATUSES}::text[])
        ) AS "hasActiveSplit"
      FROM bills b
      WHERE b.id = ${billId}::uuid
      FOR NO KEY UPDATE OF b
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
    tipAmount: new Prisma.Decimal(row.tipAmount),
    totalAmount: new Prisma.Decimal(row.totalAmount),
    remainingAmount: new Prisma.Decimal(row.remainingAmount),
    activeChargeStatus: row.activeChargeStatus,
    hasActiveDiscounts: row.hasActiveDiscounts,
    hasActiveSplit: row.hasActiveSplit,
  };
}

export function assertNoActiveCharge(bill: BillContext): void {
  if (bill.activeChargeStatus) {
    throwActiveChargeConflict(bill.activeChargeStatus);
  }
}
