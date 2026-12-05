import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatZonedDateTime } from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ReportsPrismaRepository,
  type PaymentReportRecord,
  type PaymentStatusTotalRecord,
  type PaymentsPageFilter,
  type RefundsByMethodRecord,
} from '../infrastructure/reports.prisma.repository';
import type { CsvDownload } from './get-sales-by-order.service';
import { csvStream, type CsvCell } from './report-csv';
import {
  EN_CSV_HEADERS,
  EN_METHOD_LABELS,
  EN_PAYMENT_SOURCE_LABELS,
  EN_PAYMENT_STATUS_LABELS,
  localizeCaja,
  normalizeReportLocale,
  reportLiterals,
  type ReportLocale,
} from './report-text-en';
import {
  PAYMENT_SOURCE_LABELS,
  PAYMENT_STATUS_LABELS,
  labelOf,
} from './report-labels';
import {
  decodeCursor,
  encodeCursor,
  type CursorValueKind,
} from './report-cursor';
import {
  ReportScopeService,
  type ReportScopeQuery,
} from './report-scope.service';
import {
  CAJA_ONLINE_LABEL,
  CAJA_UNASSIGNED_LABEL,
  CSV_BATCH_SIZE,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  METHOD_LABELS,
  UNCLASSIFIED_METHOD,
  type KeysetCursor,
  type MethodKey,
  type PaymentsOrderBy,
  type ReportScope,
  type SortDirection,
} from './report-types';

export type PaymentsReportQuery = ReportScopeQuery & {
  kind?: 'payment' | 'attempt' | 'all';
  provider?: string;
  paymentStatus?: string;
  orderBy?: PaymentsOrderBy;
  direction?: SortDirection;
  cursor?: string;
  limit?: number;
};

export type PaymentsReportRow = {
  id: string;
  kind: 'PAYMENT' | 'ATTEMPT';
  createdAt: string;
  paidAt: string | null;
  billId: string | null;
  orderNumber: string | null;
  table: string | null;
  method: MethodKey | null;
  provider: string;
  providerReference: string | null;
  status: string;
  providerStatus: string | null;
  providerStatusDetail: string | null;
  failureReason: string | null;
  amount: string;
  tip: string;
  total: string;
  cashier: string | null;
  caja: string;
  source: string | null;
  refunded: string;
  refundedTip: string;
  refundStatus: 'NONE' | 'PARTIAL' | 'FULL';
};

export type PaymentsReportStatusTotal = {
  status: string;
  count: number;
  amount: string;
  tip: string;
};

export type PaymentsReportMethodTotal = {
  method: MethodKey;
  count: number;
  amount: string;
  tip: string;
  refunded: string;
  refundedTip: string;
  net: string;
};

export type PaymentsReportOtherPeriod = {
  included: boolean;
  refunded: string;
  tipRefunded: string;
  byMethod: { method: MethodKey; refunded: string; tipRefunded: string }[];
};

export type PaymentsReportResponse = {
  from: string;
  to: string;
  timeZone: string;
  businessDayStartHour: number;
  cashierId: string | null;
  orderBy: PaymentsOrderBy;
  direction: SortDirection;
  rows: PaymentsReportRow[];
  totals: {
    byStatus: PaymentsReportStatusTotal[];
    byMethod: PaymentsReportMethodTotal[];
    otherPeriod: PaymentsReportOtherPeriod;
  };
  nextCursor: string | null;
  limit: number;
};

const CURSOR_KINDS: Record<PaymentsOrderBy, CursorValueKind> = {
  eventAt: 'timestamp',
  amount: 'number',
  tip: 'number',
};

function sortValueOf(
  record: PaymentReportRecord,
  orderBy: PaymentsOrderBy,
): string {
  switch (orderBy) {
    case 'amount':
      return new Prisma.Decimal(record.amount).toFixed(2);
    case 'tip':
      return new Prisma.Decimal(record.tip).toFixed(2);
    default:
      return record.event_at.toISOString();
  }
}

const ZERO = new Prisma.Decimal(0);
const money = (value: Prisma.Decimal.Value): string =>
  new Prisma.Decimal(value).toFixed(0);

function describeCaja(record: PaymentReportRecord): string {
  if (record.staff_name) {
    return record.staff_name;
  }

  return record.source === 'WEB_QR' || record.kind === 'ATTEMPT'
    ? CAJA_ONLINE_LABEL
    : CAJA_UNASSIGNED_LABEL;
}

export function buildPaymentsReportRow(
  record: PaymentReportRecord,
): PaymentsReportRow {
  const amount = new Prisma.Decimal(record.amount);
  const tip = new Prisma.Decimal(record.tip);

  return {
    id: record.id,
    kind: record.kind,
    createdAt: record.created_at.toISOString(),
    paidAt: record.paid_at?.toISOString() ?? null,
    billId: record.bill_id,
    orderNumber: record.order_number,
    table: record.table_name,
    method: record.method as MethodKey | null,
    provider: record.provider,
    providerReference: record.provider_reference,
    status: record.status,
    providerStatus: record.provider_status,
    providerStatusDetail: record.provider_status_detail,
    failureReason: record.failure_reason,
    amount: money(amount),
    tip: money(tip),
    total: money(amount.add(tip)),
    cashier: record.staff_name,
    caja: describeCaja(record),
    source: record.source,
    refunded: money(record.refunded ?? 0),
    refundedTip: money(record.refunded_tip ?? 0),
    refundStatus: (record.refund_status ??
      'NONE') as PaymentsReportRow['refundStatus'],
  };
}

type MethodSums = {
  count: number;
  amount: Prisma.Decimal;
  tip: Prisma.Decimal;
  refunded: Prisma.Decimal;
  refundedTip: Prisma.Decimal;
};

const EMPTY_SUMS: MethodSums = {
  count: 0,
  amount: ZERO,
  tip: ZERO,
  refunded: ZERO,
  refundedTip: ZERO,
};

export function buildPaymentsReportTotals(
  records: PaymentStatusTotalRecord[],
  allRefundsByMethod: RefundsByMethodRecord[] | null = null,
): PaymentsReportResponse['totals'] {
  const byStatus = new Map<string, MethodSums>();
  const byMethod = new Map<string, MethodSums>();

  for (const record of records) {
    const status = byStatus.get(record.status) ?? EMPTY_SUMS;

    byStatus.set(record.status, {
      count: status.count + record.count,
      amount: status.amount.add(record.consumption),
      tip: status.tip.add(record.tip),
      refunded: status.refunded.add(record.refunded ?? 0),
      refundedTip: status.refundedTip.add(record.refunded_tip ?? 0),
    });

    if (record.kind === 'PAYMENT' && record.status === 'PAID') {
      const key = record.method ?? UNCLASSIFIED_METHOD;
      const method = byMethod.get(key) ?? EMPTY_SUMS;

      byMethod.set(key, {
        count: method.count + record.count,
        amount: method.amount.add(record.consumption),
        tip: method.tip.add(record.tip),
        refunded: method.refunded.add(record.refunded ?? 0),
        refundedTip: method.refundedTip.add(record.refunded_tip ?? 0),
      });
    }
  }

  const otherByMethod: PaymentsReportOtherPeriod['byMethod'] = [];
  let otherRefunded = ZERO;
  let otherTipRefunded = ZERO;

  if (allRefundsByMethod) {
    for (const record of allRefundsByMethod) {
      const key = record.method;
      const rows = byMethod.get(key) ?? EMPTY_SUMS;
      const refunded = new Prisma.Decimal(record.consumption).sub(
        rows.refunded,
      );
      const tipRefunded = new Prisma.Decimal(record.tip).sub(rows.refundedTip);

      if (!refunded.isZero() || !tipRefunded.isZero()) {
        otherByMethod.push({
          method: key as MethodKey,
          refunded: money(refunded),
          tipRefunded: money(tipRefunded),
        });
        otherRefunded = otherRefunded.add(refunded);
        otherTipRefunded = otherTipRefunded.add(tipRefunded);
      }
    }
  }

  return {
    byStatus: [...byStatus.entries()].map(([status, value]) => ({
      status,
      count: value.count,
      amount: money(value.amount),
      tip: money(value.tip),
    })),
    byMethod: [...byMethod.entries()].map(([method, value]) => ({
      method: method as MethodKey,
      count: value.count,
      amount: money(value.amount),
      tip: money(value.tip),
      refunded: money(value.refunded),
      refundedTip: money(value.refundedTip),
      net: money(value.amount.sub(value.refunded)),
    })),
    otherPeriod: {
      included: allRefundsByMethod !== null,
      refunded: money(otherRefunded),
      tipRefunded: money(otherTipRefunded),
      byMethod: otherByMethod,
    },
  };
}

export const PAYMENTS_CSV_HEADERS = [
  'Fecha',
  'Fecha pago',
  'Tipo',
  'Comanda',
  'Mesa',
  'Medio de pago',
  'Proveedor',
  'Referencia',
  'Estado',
  'Estado proveedor',
  'Detalle proveedor',
  'Motivo de falla',
  'Monto',
  'Propina',
  'Total cobrado',
  'Caja',
  'Cajero',
  'Origen',
  'Reembolsado',
  'Propina reembolsada',
];

function paymentRowToCsv(
  row: PaymentsReportRow,
  timeZone: string,
  locale: ReportLocale,
): CsvCell[] {
  const literals = reportLiterals(locale);
  const english = locale === 'en';
  const methodLabels = english ? EN_METHOD_LABELS : METHOD_LABELS;

  return [
    formatZonedDateTime(new Date(row.createdAt), timeZone),
    row.paidAt ? formatZonedDateTime(new Date(row.paidAt), timeZone) : null,
    row.kind === 'PAYMENT' ? literals.payment : literals.attempt,
    row.orderNumber,
    row.table,
    row.kind === 'PAYMENT'
      ? methodLabels[row.method ?? UNCLASSIFIED_METHOD]
      : null,
    row.provider,
    row.providerReference,
    labelOf(
      english ? EN_PAYMENT_STATUS_LABELS : PAYMENT_STATUS_LABELS,
      row.status,
    ),
    row.providerStatus,
    row.providerStatusDetail,
    row.failureReason,
    Number(row.amount),
    Number(row.tip),
    Number(row.total),
    localizeCaja(locale, row.caja),
    row.cashier,
    labelOf(
      english ? EN_PAYMENT_SOURCE_LABELS : PAYMENT_SOURCE_LABELS,
      row.source,
    ),
    Number(row.refunded),
    Number(row.refundedTip),
  ];
}

@Injectable()
export class GetPaymentsReportService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly reportsRepository: ReportsPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: PaymentsReportQuery,
  ): Promise<PaymentsReportResponse> {
    const scope = await this.scopeService.resolve(authUser, branchId, query, {
      forCsv: false,
    });
    const filter = this.toFilter(scope, query);
    const limit = Math.min(query.limit ?? DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT);

    const [page, totalRecords, otherPeriod] = await Promise.all([
      this.loadPage(
        filter,
        decodeCursor(query.cursor, CURSOR_KINDS[filter.orderBy]),
        limit,
      ),
      this.reportsRepository.findPaymentStatusTotals(filter),
      this.loadAllRefunds(filter),
    ]);

    return {
      from: scope.from,
      to: scope.to,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      cashierId: scope.cashierId,
      orderBy: filter.orderBy,
      direction: filter.direction,
      rows: page.rows,
      totals: buildPaymentsReportTotals(totalRecords, otherPeriod),
      nextCursor: page.nextCursor,
      limit,
    };
  }

  async executeCsv(
    authUser: JwtPayload,
    branchId: string,
    query: PaymentsReportQuery,
  ): Promise<CsvDownload> {
    const locale = normalizeReportLocale(query.locale);
    const scope = await this.scopeService.resolve(authUser, branchId, query, {
      forCsv: true,
    });
    const filter = this.toFilter(scope, query);

    return {
      filename: `pagos_${branchId}_${scope.from}_${scope.to}.csv`,
      stream: csvStream(
        locale === 'en' ? EN_CSV_HEADERS.payments : PAYMENTS_CSV_HEADERS,
        this.csvLines(filter, scope.timeZone, locale),
      ),
    };
  }

  private async *csvLines(
    filter: PaymentsPageFilter,
    timeZone: string,
    locale: ReportLocale,
  ): AsyncGenerator<CsvCell[]> {
    let cursor: KeysetCursor | null = null;

    do {
      const page = await this.loadPage(filter, cursor, CSV_BATCH_SIZE);

      for (const row of page.rows) {
        yield paymentRowToCsv(row, timeZone, locale);
      }

      cursor = decodeCursor(
        page.nextCursor ?? undefined,
        CURSOR_KINDS[filter.orderBy],
      );
    } while (cursor !== null);
  }

  private loadAllRefunds(
    filter: PaymentsPageFilter,
  ): Promise<RefundsByMethodRecord[] | null> {
    const rowSpecific =
      filter.kind === 'attempt' ||
      filter.status !== null ||
      filter.q !== null ||
      filter.timeFromMinute !== null ||
      filter.timeToMinute !== null ||
      filter.weekdays.length > 0 ||
      filter.hasTip !== null ||
      filter.minTip !== null ||
      filter.minAmount !== null ||
      filter.maxAmount !== null;

    return rowSpecific
      ? Promise.resolve(null)
      : this.reportsRepository.findRefundsByMethod(filter);
  }

  private toFilter(
    scope: ReportScope,
    query: PaymentsReportQuery,
  ): PaymentsPageFilter {
    return {
      ...scope.filters,
      branchId: scope.branchId,
      start: scope.start,
      end: scope.end,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      cashierId: scope.cashierId,
      methods: scope.methods,
      kind: query.kind ?? 'all',
      provider: query.provider ?? null,
      status: query.paymentStatus ?? null,
      orderBy: query.orderBy ?? 'eventAt',
      direction: query.direction ?? 'desc',
    };
  }

  private async loadPage(
    filter: PaymentsPageFilter,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<{ rows: PaymentsReportRow[]; nextCursor: string | null }> {
    const fetched = await this.reportsRepository.findPaymentsPage(
      filter,
      cursor,
      limit + 1,
    );
    const hasMore = fetched.length > limit;
    const records = hasMore ? fetched.slice(0, limit) : fetched;
    const last = records[records.length - 1];

    return {
      rows: records.map(buildPaymentsReportRow),
      nextCursor:
        hasMore && last
          ? encodeCursor({
              value: sortValueOf(last, filter.orderBy),
              id: last.id,
            })
          : null,
    };
  }
}
