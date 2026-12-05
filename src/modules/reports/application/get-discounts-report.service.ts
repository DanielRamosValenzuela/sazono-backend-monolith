import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { formatZonedDateTime } from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  DISCOUNTS_CSV_TEXT,
  normalizeCsvLocale,
} from './discounts-waste-csv-text';
import type { CsvDownload } from './get-sales-by-order.service';
import type { CsvCell } from './report-csv';
import { money, rowsCsv } from './insights-shared';
import { DISCOUNT_REASON_LABELS } from './report-labels';
import {
  ReportScopeService,
  type ReportScopeQuery,
} from './report-scope.service';

export const MAX_DISCOUNT_ROWS = 500;
export const MAX_DISCOUNT_CSV_ROWS = 10000;
const HIGH_PERCENT_ALERT = new Prisma.Decimal(80);
const REPEAT_ALERT_COUNT = 5;

export type DiscountsReportQuery = Pick<ReportScopeQuery, 'from' | 'to'> & {
  cashierId?: string;
  reasonCode?: string;
  voided?: string;
};

export type DiscountsCsvQuery = DiscountsReportQuery & { locale?: string };

type DiscountAggregateRecord = {
  reason_code: string;
  applied_by_id: string;
  applied_by_name: string | null;
  approved_by_id: string | null;
  approved_by_name: string | null;
  voided: boolean;
  n: number;
  amount: Prisma.Decimal.Value;
};

type DiscountRowRecord = {
  id: string;
  bill_id: string;
  created_at: Date;
  ticket_number: number | null;
  table_name: string;
  bill_item_name: string | null;
  type: string;
  value: Prisma.Decimal.Value;
  amount: Prisma.Decimal.Value;
  reason_code: string;
  reason_text: string;
  applied_by_id: string;
  applied_by_name: string | null;
  approved_by_id: string | null;
  approved_by_name: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  bill_subtotal: Prisma.Decimal.Value;
};

export type DiscountReportRow = {
  id: string;
  billId: string;
  createdAt: string;
  orderNumber: string;
  table: string;
  line: string | null;
  type: string;
  value: string;
  amount: string;
  reasonCode: string;
  reasonText: string;
  appliedById: string;
  appliedBy: string | null;
  approvedBy: string | null;
  voided: boolean;
  voidReason: string | null;
  highPercent: boolean;
};

export type DiscountGroupTotal = {
  key: string;
  label: string;
  count: number;
  amount: string;
  alert: boolean;
};

export type DiscountsReportResponse = {
  branchId: string;
  from: string;
  to: string;
  timeZone: string;
  cashierScoped: boolean;
  truncated: boolean;
  totalRows: number;
  totals: { count: number; amount: string; voidedCount: number };
  byReason: DiscountGroupTotal[];
  byCashier: DiscountGroupTotal[];
  byApprover: DiscountGroupTotal[];
  rows: DiscountReportRow[];
};

type Group = { label: string; count: number; amount: Prisma.Decimal };

function isHighPercent(record: DiscountRowRecord): boolean {
  const subtotal = new Prisma.Decimal(record.bill_subtotal);

  return (
    record.voided_at === null &&
    subtotal.gt(0) &&
    new Prisma.Decimal(record.amount)
      .mul(100)
      .div(subtotal)
      .gte(HIGH_PERCENT_ALERT)
  );
}

function toGroups(
  groups: Map<string, Group>,
  alertAt: number | null,
): DiscountGroupTotal[] {
  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      label: group.label,
      count: group.count,
      amount: money(group.amount),
      alert: alertAt !== null && group.count >= alertAt,
    }))
    .sort((a, b) => Number(b.amount) - Number(a.amount));
}

function addTo(
  groups: Map<string, Group>,
  key: string,
  label: string,
  amount: Prisma.Decimal,
  count: number,
) {
  const current = groups.get(key) ?? {
    label,
    count: 0,
    amount: new Prisma.Decimal(0),
  };

  groups.set(key, {
    label,
    count: current.count + count,
    amount: current.amount.add(amount),
  });
}

type DiscountsLoad = {
  scope: Awaited<ReturnType<ReportScopeService['resolve']>>;
  records: DiscountRowRecord[];
  aggregates: DiscountAggregateRecord[];
};

@Injectable()
export class GetDiscountsReportService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly prisma: PrismaService,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: DiscountsReportQuery,
  ): Promise<DiscountsReportResponse> {
    const { scope, records, aggregates } = await this.load(
      authUser,
      branchId,
      query,
      false,
    );
    const truncated = records.length > MAX_DISCOUNT_ROWS;
    const page = truncated ? records.slice(0, MAX_DISCOUNT_ROWS) : records;
    const byReason = new Map<string, Group>();
    const byCashier = new Map<string, Group>();
    const byApprover = new Map<string, Group>();
    let total = new Prisma.Decimal(0);
    let voidedCount = 0;
    let activeCount = 0;

    for (const aggregate of aggregates) {
      const amount = new Prisma.Decimal(aggregate.amount);

      if (aggregate.voided) {
        voidedCount += aggregate.n;
        continue;
      }

      activeCount += aggregate.n;
      total = total.add(amount);
      addTo(
        byReason,
        aggregate.reason_code,
        DISCOUNT_REASON_LABELS[aggregate.reason_code] ?? aggregate.reason_code,
        amount,
        aggregate.n,
      );
      addTo(
        byCashier,
        aggregate.applied_by_id,
        aggregate.applied_by_name ?? aggregate.applied_by_id,
        amount,
        aggregate.n,
      );

      if (aggregate.approved_by_id) {
        addTo(
          byApprover,
          aggregate.approved_by_id,
          aggregate.approved_by_name ?? aggregate.approved_by_id,
          amount,
          aggregate.n,
        );
      }
    }

    const rows = page.map((record): DiscountReportRow => {
      const amount = new Prisma.Decimal(record.amount);
      const voided = record.voided_at !== null;

      return {
        id: record.id,
        billId: record.bill_id,
        createdAt: record.created_at.toISOString(),
        orderNumber: record.ticket_number?.toString() ?? '',
        table: record.table_name,
        line: record.bill_item_name,
        type: record.type,
        value: new Prisma.Decimal(record.value).toString(),
        amount: money(amount),
        reasonCode: record.reason_code,
        reasonText: record.reason_text,
        appliedById: record.applied_by_id,
        appliedBy: record.applied_by_name,
        approvedBy: record.approved_by_name,
        voided,
        voidReason: record.void_reason,
        highPercent: isHighPercent(record),
      };
    });

    return {
      branchId,
      from: scope.from,
      to: scope.to,
      timeZone: scope.timeZone,
      cashierScoped: scope.cashierScoped,
      truncated,
      totalRows: activeCount + voidedCount,
      totals: { count: activeCount, amount: money(total), voidedCount },
      byReason: toGroups(byReason, null),
      byCashier: toGroups(byCashier, REPEAT_ALERT_COUNT),
      byApprover: toGroups(byApprover, null),
      rows,
    };
  }

  async executeCsv(
    authUser: JwtPayload,
    branchId: string,
    query: DiscountsCsvQuery,
  ): Promise<CsvDownload> {
    const { scope, records } = await this.load(authUser, branchId, query, true);
    const text = DISCOUNTS_CSV_TEXT[normalizeCsvLocale(query.locale)];
    const truncated = records.length > MAX_DISCOUNT_CSV_ROWS;
    const page = truncated ? records.slice(0, MAX_DISCOUNT_CSV_ROWS) : records;
    const lines: CsvCell[][] = page.map((record) => [
      formatZonedDateTime(record.created_at, scope.timeZone),
      record.ticket_number?.toString() ?? '',
      record.table_name,
      record.bill_item_name,
      record.type === 'PERCENT' ? text.percent : text.fixed,
      Number(record.value),
      Number(record.amount),
      text.reasons[record.reason_code] ?? record.reason_code,
      record.reason_text,
      record.applied_by_name,
      record.approved_by_name,
      record.voided_at === null ? text.active : text.voided,
      record.void_reason,
      isHighPercent(record) ? text.yes : text.no,
    ]);

    if (truncated) {
      lines.push([text.truncated, ...text.headers.slice(1).map(() => null)]);
    }

    return rowsCsv(
      `descuentos_${branchId}_${scope.from}_${scope.to}.csv`,
      text.headers,
      lines,
    );
  }

  private async load(
    authUser: JwtPayload,
    branchId: string,
    query: DiscountsReportQuery,
    forCsv: boolean,
  ): Promise<DiscountsLoad> {
    const scope = await this.scopeService.resolve(authUser, branchId, query, {
      forCsv,
    });
    const voidedFilter =
      query.voided === 'true'
        ? Prisma.sql`AND d.voided_at IS NOT NULL`
        : query.voided === 'false'
          ? Prisma.sql`AND d.voided_at IS NULL`
          : Prisma.empty;
    const reasonFilter = query.reasonCode
      ? Prisma.sql`AND d.reason_code::text = ${query.reasonCode}`
      : Prisma.empty;
    const cashierFilter = scope.cashierId
      ? Prisma.sql`AND d.applied_by_staff_user_id = ${scope.cashierId}::uuid`
      : Prisma.empty;
    const limit = (forCsv ? MAX_DISCOUNT_CSV_ROWS : MAX_DISCOUNT_ROWS) + 1;
    const rowsQuery = this.prisma.$queryRaw<DiscountRowRecord[]>(Prisma.sql`
      SELECT
        d.id::text AS id,
        d.bill_id::text AS bill_id,
        d.created_at,
        ts.ticket_number,
        t.name AS table_name,
        bi.description AS bill_item_name,
        d.type::text AS type,
        d.value,
        d.amount,
        d.reason_code::text AS reason_code,
        d.reason_text,
        d.applied_by_staff_user_id::text AS applied_by_id,
        NULLIF(TRIM(CONCAT(ab.first_name, ' ', ab.last_name)), '') AS applied_by_name,
        d.approved_by_staff_user_id::text AS approved_by_id,
        NULLIF(TRIM(CONCAT(ap.first_name, ' ', ap.last_name)), '') AS approved_by_name,
        d.voided_at,
        d.void_reason,
        b.subtotal_amount AS bill_subtotal
      FROM bill_discounts d
      JOIN bills b ON b.id = d.bill_id
      JOIN table_sessions ts ON ts.id = b.table_session_id
      JOIN tables t ON t.id = ts.table_id
      LEFT JOIN bill_items bi ON bi.id = d.bill_item_id
      LEFT JOIN staff_users ab ON ab.id = d.applied_by_staff_user_id
      LEFT JOIN staff_users ap ON ap.id = d.approved_by_staff_user_id
      WHERE d.branch_id = ${branchId}::uuid
        AND d.created_at >= ${scope.start}
        AND d.created_at < ${scope.end}
        ${voidedFilter}
        ${reasonFilter}
        ${cashierFilter}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT ${limit}
    `);

    if (forCsv) {
      return { scope, records: await rowsQuery, aggregates: [] };
    }

    const aggregatesQuery = this.prisma.$queryRaw<
      DiscountAggregateRecord[]
    >(Prisma.sql`
      SELECT
        d.reason_code::text AS reason_code,
        d.applied_by_staff_user_id::text AS applied_by_id,
        NULLIF(TRIM(CONCAT(ab.first_name, ' ', ab.last_name)), '') AS applied_by_name,
        d.approved_by_staff_user_id::text AS approved_by_id,
        NULLIF(TRIM(CONCAT(ap.first_name, ' ', ap.last_name)), '') AS approved_by_name,
        (d.voided_at IS NOT NULL) AS voided,
        COUNT(*)::int AS n,
        COALESCE(SUM(d.amount), 0) AS amount
      FROM bill_discounts d
      LEFT JOIN staff_users ab ON ab.id = d.applied_by_staff_user_id
      LEFT JOIN staff_users ap ON ap.id = d.approved_by_staff_user_id
      WHERE d.branch_id = ${branchId}::uuid
        AND d.created_at >= ${scope.start}
        AND d.created_at < ${scope.end}
        ${voidedFilter}
        ${reasonFilter}
        ${cashierFilter}
      GROUP BY 1, 2, 3, 4, 5, 6
    `);
    const [records, aggregates] = await Promise.all([
      rowsQuery,
      aggregatesQuery,
    ]);

    return { scope, records, aggregates };
  }
}
