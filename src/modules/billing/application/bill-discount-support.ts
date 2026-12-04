import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillSplitStatus,
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
  type TerminalChargeStatus,
} from '@prisma/client';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';
import { assertNoActiveTerminalCharge } from '../../payments/application/assert-no-active-terminal-charge';
import { settleBillIfFullyPaid } from '../../payments/application/settle-bill-if-fully-paid';
import type {
  BillDiscountDto,
  DiscountBillTotalsDto,
} from '../presentation/http/dto/discounts.dto';
import { computeBillTotals } from '../domain/tax-policy';

export const PAYMENT_IN_PROGRESS_WINDOW_MS = 15 * 60 * 1000;

const PAYABLE_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

export type DiscountBillRecord = {
  id: string;
  tableSessionId: string;
  branchId: string;
  status: BillStatus;
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  remainingAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
};

export function findDiscountBill(
  client: Prisma.TransactionClient,
  branchId: string,
  billId: string,
): Promise<DiscountBillRecord | null> {
  return client.bill.findFirst({ where: { id: billId, branchId } });
}

type LockedDiscountBillRow = {
  id: string;
  tableSessionId: string;
  branchId: string;
  status: BillStatus;
  subtotalAmount: string;
  discountAmount: string;
  tipAmount: string;
  totalAmount: string;
  remainingAmount: string;
  refundedAmount: string;
};

export async function lockDiscountBill(
  tx: Prisma.TransactionClient,
  branchId: string,
  billId: string,
): Promise<DiscountBillRecord> {
  const [row] = await tx.$queryRaw<LockedDiscountBillRow[]>(
    Prisma.sql`
      SELECT
        id::text AS id,
        table_session_id::text AS "tableSessionId",
        branch_id::text AS "branchId",
        status::text AS status,
        subtotal_amount::text AS "subtotalAmount",
        discount_amount::text AS "discountAmount",
        tip_amount::text AS "tipAmount",
        total_amount::text AS "totalAmount",
        remaining_amount::text AS "remainingAmount",
        refunded_amount::text AS "refundedAmount"
      FROM bills
      WHERE id = ${billId}::uuid AND branch_id = ${branchId}::uuid
      FOR NO KEY UPDATE
    `,
  );

  return requireDiscountBill(
    row
      ? {
          id: row.id,
          tableSessionId: row.tableSessionId,
          branchId: row.branchId,
          status: row.status,
          subtotalAmount: new Prisma.Decimal(row.subtotalAmount),
          discountAmount: new Prisma.Decimal(row.discountAmount),
          tipAmount: new Prisma.Decimal(row.tipAmount),
          totalAmount: new Prisma.Decimal(row.totalAmount),
          remainingAmount: new Prisma.Decimal(row.remainingAmount),
          refundedAmount: new Prisma.Decimal(row.refundedAmount),
        }
      : null,
  );
}

type StaffName = { firstName: string; lastName: string };

type DiscountGuardsRow = {
  activeChargeStatus: TerminalChargeStatus | null;
  pendingPayments: number;
  settings: { percent: string | null; amount: string | null } | null;
  activeSplit: { id: string; hasPayments: boolean } | null;
  actor: StaffName | null;
  approver: StaffName | null;
};

export type DiscountGuards = {
  activeChargeStatus: TerminalChargeStatus | null;
  pendingPayments: number;
  settings: {
    percent: Prisma.Decimal | null;
    amount: Prisma.Decimal | null;
  } | null;
  activeSplit: { id: string; hasPayments: boolean } | null;
  actor: StaffName | null;
  approver: StaffName | null;
};

export async function readDiscountGuards(
  tx: Prisma.TransactionClient,
  branchId: string,
  billId: string,
  staff: { actorStaffUserId: string; approverStaffUserId: string | null },
): Promise<DiscountGuards> {
  const [row] = await tx.$queryRaw<DiscountGuardsRow[]>(
    Prisma.sql`
      SELECT
        (
          SELECT tc.status::text
          FROM terminal_charges tc
          WHERE tc.bill_id = ${billId}::uuid
            AND tc.status::text IN (${Prisma.join(ACTIVE_CHARGE_STATUSES)})
          LIMIT 1
        ) AS "activeChargeStatus",
        (
          SELECT COUNT(*)::int
          FROM payment_attempts pa
          WHERE pa.bill_id = ${billId}::uuid
            AND pa.status::text = ${PaymentAttemptStatus.PENDING}
            AND pa.created_at >= ${new Date(Date.now() - PAYMENT_IN_PROGRESS_WINDOW_MS)}
        ) AS "pendingPayments",
        (
          SELECT json_build_object(
            'percent', bs.discount_approval_percent::text,
            'amount', bs.discount_approval_amount::text
          )
          FROM branch_settings bs
          WHERE bs.branch_id = ${branchId}::uuid
        ) AS "settings",
        (
          SELECT json_build_object(
            'id', s.id::text,
            'hasPayments', EXISTS (
              SELECT 1 FROM bill_split_participants p
              WHERE p.bill_split_id = s.id AND p.paid_amount > 0
            )
          )
          FROM bill_splits s
          WHERE s.bill_id = ${billId}::uuid
            AND s.status::text IN (${Prisma.join([BillSplitStatus.OPEN, BillSplitStatus.PARTIALLY_PAID])})
          LIMIT 1
        ) AS "activeSplit",
        (
          SELECT json_build_object('firstName', u.first_name, 'lastName', u.last_name)
          FROM staff_users u
          WHERE u.id = ${staff.actorStaffUserId}::uuid
        ) AS "actor",
        (
          SELECT json_build_object('firstName', u.first_name, 'lastName', u.last_name)
          FROM staff_users u
          WHERE u.id = ${staff.approverStaffUserId}::uuid
        ) AS "approver"
    `,
  );

  return {
    activeChargeStatus: row?.activeChargeStatus ?? null,
    pendingPayments: row?.pendingPayments ?? 0,
    settings: row?.settings
      ? {
          percent: row.settings.percent
            ? new Prisma.Decimal(row.settings.percent)
            : null,
          amount: row.settings.amount
            ? new Prisma.Decimal(row.settings.amount)
            : null,
        }
      : null,
    activeSplit: row?.activeSplit ?? null,
    actor: row?.actor ?? null,
    approver: row?.approver ?? null,
  };
}

export function requireDiscountBill(
  bill: DiscountBillRecord | null,
): DiscountBillRecord {
  if (!bill) {
    throw new NotFoundException({
      message: 'La cuenta indicada no existe en esta sucursal.',
      code: 'BILL_NOT_FOUND',
    });
  }

  return bill;
}

export async function loadDiscountBill(
  client: Prisma.TransactionClient,
  branchId: string,
  billId: string,
): Promise<DiscountBillRecord> {
  return requireDiscountBill(await findDiscountBill(client, branchId, billId));
}

export function assertBillAcceptsDiscountChanges(bill: DiscountBillRecord) {
  if (!PAYABLE_STATUSES.includes(bill.status)) {
    throw new ConflictException({
      message:
        'Solo se pueden modificar descuentos de cuentas abiertas o con pago parcial.',
      code: 'DISCOUNT_BILL_NOT_PAYABLE',
    });
  }

  if (bill.refundedAmount.gt(0)) {
    throw new ConflictException({
      message:
        'La cuenta ya tiene reembolsos. Corrige con otro reembolso, no con un descuento.',
      code: 'DISCOUNT_BILL_HAS_REFUNDS',
    });
  }
}

export async function countPendingPaymentAttempts(
  client: Prisma.TransactionClient,
  billId: string,
): Promise<number> {
  await assertNoActiveTerminalCharge(client, billId);

  return client.paymentAttempt.count({
    where: {
      billId,
      status: 'PENDING',
      createdAt: {
        gte: new Date(Date.now() - PAYMENT_IN_PROGRESS_WINDOW_MS),
      },
    },
  });
}

export function assertNoPendingPaymentAttempts(pending: number): void {
  if (pending > 0) {
    throw new ConflictException({
      message:
        'Hay un pago en curso en esta cuenta. Espera a que termine para aplicar el descuento.',
      code: 'DISCOUNT_PAYMENT_IN_PROGRESS',
    });
  }
}

export async function assertNoPaymentInProgress(
  client: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  assertNoPendingPaymentAttempts(
    await countPendingPaymentAttempts(client, billId),
  );
}

export function assertSplitAllowsDiscountChange(split: {
  hasPayments: boolean;
}): void {
  if (split.hasPayments) {
    throw new ConflictException({
      message:
        'La cuenta tiene una division con pagos. No se puede cambiar el descuento.',
      code: 'DISCOUNT_BILL_HAS_ACTIVE_SPLIT',
    });
  }
}

export async function resolveActiveSplit(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<{ id: string } | null> {
  const split = await tx.billSplit.findFirst({
    where: {
      billId,
      status: { in: [BillSplitStatus.OPEN, BillSplitStatus.PARTIALLY_PAID] },
    },
    include: { participants: { select: { paidAmount: true } } },
  });

  if (!split) {
    return null;
  }

  assertSplitAllowsDiscountChange({
    hasPayments: split.participants.some((p) => p.paidAmount.gt(0)),
  });

  return { id: split.id };
}

export async function cancelSplit(
  tx: Prisma.TransactionClient,
  splitId: string,
): Promise<void> {
  await tx.billSplit.update({
    where: { id: splitId },
    data: { status: BillSplitStatus.CANCELLED },
  });
  await tx.billSplitParticipant.updateMany({
    where: { billSplitId: splitId },
    data: { status: BillSplitParticipantStatus.CANCELLED },
  });
}

export function paidAmountOf(bill: DiscountBillRecord): Prisma.Decimal {
  return bill.totalAmount.sub(bill.remainingAmount);
}

export async function writeBillTotals(
  tx: Prisma.TransactionClient,
  bill: DiscountBillRecord,
  discountAmount: Prisma.Decimal,
): Promise<DiscountBillRecord> {
  const paid = paidAmountOf(bill);
  const { taxAmount, totalAmount } = computeBillTotals(
    bill.subtotalAmount,
    bill.tipAmount,
    discountAmount,
  );
  const remainingAmount = totalAmount.sub(paid);
  const status = remainingAmount.lte(0)
    ? BillStatus.PAID
    : paid.lte(0)
      ? BillStatus.OPEN
      : BillStatus.PARTIALLY_PAID;
  const updated = await tx.bill.update({
    where: { id: bill.id },
    data: { discountAmount, taxAmount, totalAmount, remainingAmount, status },
  });

  if (status === BillStatus.PAID) {
    await settleBillIfFullyPaid(tx, bill);
  }

  return updated;
}

export function mapBillTotals(bill: DiscountBillRecord): DiscountBillTotalsDto {
  return {
    billId: bill.id,
    status: bill.status,
    subtotalAmount: bill.subtotalAmount.toString(),
    discountAmount: bill.discountAmount.toString(),
    consumptionAmount: bill.subtotalAmount.sub(bill.discountAmount).toString(),
    tipAmount: bill.tipAmount.toString(),
    totalAmount: bill.totalAmount.toString(),
    paidAmount: paidAmountOf(bill).toString(),
    remainingAmount: bill.remainingAmount.toString(),
  };
}

export const DISCOUNT_INCLUDE = {
  billItem: { select: { description: true } },
  appliedBy: { select: { firstName: true, lastName: true } },
  approvedBy: { select: { firstName: true, lastName: true } },
  voidedBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.BillDiscountInclude;

export type DiscountRecord = Prisma.BillDiscountGetPayload<{
  include: typeof DISCOUNT_INCLUDE;
}>;

const fullName = (user: { firstName: string; lastName: string } | null) =>
  user ? `${user.firstName} ${user.lastName}`.trim() : null;

export function mapDiscount(record: DiscountRecord): BillDiscountDto {
  return {
    id: record.id,
    billId: record.billId,
    billItemId: record.billItemId,
    billItemDescription: record.billItem?.description ?? null,
    type: record.type,
    value: record.value.toString(),
    amount: record.amount.toString(),
    reasonCode: record.reasonCode,
    reasonText: record.reasonText,
    appliedByStaffUserId: record.appliedByStaffUserId,
    appliedByName: fullName(record.appliedBy) ?? '',
    appliedByRole: record.appliedByRole,
    approvedByStaffUserId: record.approvedByStaffUserId,
    approvedByName: fullName(record.approvedBy),
    voidedAt: record.voidedAt?.toISOString() ?? null,
    voidedByStaffUserId: record.voidedByStaffUserId,
    voidedByName: fullName(record.voidedBy),
    voidReason: record.voidReason,
    createdAt: record.createdAt.toISOString(),
  };
}
