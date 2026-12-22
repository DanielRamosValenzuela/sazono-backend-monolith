import { Prisma } from '@prisma/client';
import { businessDateKey } from '../../../common/time/restaurant-time';
import {
  addBusinessDays,
  CARD_TIP_PAYOUT_BUSINESS_DAYS,
} from '../../reports/application/get-tips-report.service';

export const TIP_DUE_COUNTRY = 'CL';

export type LedgerRow = {
  id: string;
  staffUserId: string | null;
  agreementId: string | null;
  method: string | null;
  paidAt: Date;
  amount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  refundedTipAmount: Prisma.Decimal;
  pending: Prisma.Decimal;
};

export type TipDueRules = {
  country: string;
  timeZone: string;
  businessDayStartHour: number;
};

export type TipBucket = {
  amount: string;
  payments: number;
  refundedAfterDelivery: string;
  oldestNonCashAt: string | null;
  dueDate: string | null;
  overdue: boolean;
};

export type TipPaymentDetail = {
  paymentId: string;
  paidAt: string | null;
  method: string | null;
  totalPaid: string;
  consumption: string;
  tip: string;
  refundedTip: string;
};

type PaymentFigures = {
  id: string;
  paidAt: Date | null;
  method: string | null;
  amount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  refundedTipAmount: Prisma.Decimal;
};

export function toPaymentDetail(payment: PaymentFigures): TipPaymentDetail {
  return {
    paymentId: payment.id,
    paidAt: payment.paidAt?.toISOString() ?? null,
    method: payment.method,
    totalPaid: payment.amount.toString(),
    consumption: payment.amount.sub(payment.tipAmount).toString(),
    tip: payment.tipAmount.toString(),
    refundedTip: payment.refundedTipAmount.toString(),
  };
}

export const OWN_TIPS_SQL = (staffUserId: string) =>
  Prisma.sql`p.tip_agreement_id IS NULL AND p.tip_staff_user_id = ${staffUserId}::uuid`;

export const POOL_TIPS_SQL = (
  agreementId: string,
  includeNeverAssigned: boolean,
) =>
  includeNeverAssigned
    ? Prisma.sql`(p.tip_agreement_id = ${agreementId}::uuid OR (p.tip_agreement_id IS NULL AND p.tip_staff_user_id IS NULL))`
    : Prisma.sql`p.tip_agreement_id = ${agreementId}::uuid`;

export function groupLedger(
  rows: LedgerRow[],
  activeAgreementId: string | null,
) {
  const own = new Map<string, LedgerRow[]>();
  const pools = new Map<string, LedgerRow[]>();
  const unassigned: LedgerRow[] = [];
  const add = (groups: Map<string, LedgerRow[]>, key: string, row: LedgerRow) =>
    groups.set(key, [...(groups.get(key) ?? []), row]);

  for (const row of rows) {
    const poolId =
      row.agreementId ?? (row.staffUserId === null ? activeAgreementId : null);

    if (poolId) {
      add(pools, poolId, row);
    } else if (row.staffUserId) {
      add(own, row.staffUserId, row);
    } else {
      unassigned.push(row);
    }
  }

  return { own, pools, unassigned };
}

export function loadLedger(
  client: Pick<Prisma.TransactionClient, '$queryRaw'>,
  branchId: string,
  cutoff: Date,
  filter: Prisma.Sql = Prisma.sql`TRUE`,
): Promise<LedgerRow[]> {
  return client.$queryRaw<LedgerRow[]>(Prisma.sql`
    SELECT
      p.id::text AS id,
      p.tip_staff_user_id::text AS "staffUserId",
      p.tip_agreement_id::text AS "agreementId",
      p.method::text AS method,
      p.paid_at AS "paidAt",
      p.amount,
      p.tip_amount AS "tipAmount",
      p.refunded_tip_amount AS "refundedTipAmount",
      p.tip_amount - p.refunded_tip_amount - COALESCE(d.covered, 0) AS pending
    FROM payments p
    JOIN bills b ON b.id = p.bill_id
    LEFT JOIN LATERAL (
      SELECT SUM(sp.amount) AS covered
      FROM tip_settlement_payments sp
      JOIN tip_settlements s ON s.id = sp.settlement_id
      WHERE sp.payment_id = p.id AND s.voided_at IS NULL
    ) d ON TRUE
    WHERE b.branch_id = ${branchId}::uuid
      AND p.status = 'PAID'
      AND p.tip_assigned_at IS NOT NULL
      AND p.paid_at <= ${cutoff}
      AND ${filter}
      AND p.tip_amount - p.refunded_tip_amount - COALESCE(d.covered, 0) <> 0
    ORDER BY p.paid_at, p.id
  `);
}

export function summarizeTips(
  rows: LedgerRow[],
  rules: TipDueRules,
  now: Date,
): TipBucket {
  let amount = new Prisma.Decimal(0);
  let refunded = new Prisma.Decimal(0);
  let payments = 0;
  let oldest: Date | null = null;

  for (const row of rows) {
    if (row.pending.lt(0)) {
      refunded = refunded.add(row.pending);
      continue;
    }

    amount = amount.add(row.pending);
    payments += 1;

    if (row.method !== 'CASH' && (!oldest || row.paidAt < oldest)) {
      oldest = row.paidAt;
    }
  }

  const dayOf = (instant: Date) =>
    businessDateKey(instant, rules.timeZone, rules.businessDayStartHour);
  const dueDate =
    oldest && rules.country === TIP_DUE_COUNTRY
      ? addBusinessDays(dayOf(oldest), CARD_TIP_PAYOUT_BUSINESS_DAYS)
      : null;

  return {
    amount: amount.toString(),
    payments,
    refundedAfterDelivery: refunded.toString(),
    oldestNonCashAt: oldest?.toISOString() ?? null,
    dueDate,
    overdue: dueDate !== null && dueDate < dayOf(now),
  };
}
