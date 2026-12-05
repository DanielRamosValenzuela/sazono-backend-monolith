import type { Readable } from 'node:stream';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatZonedDateTime } from '../../../common/time/restaurant-time';
import { computeVatBreakdown } from '../../billing/domain/tax-policy';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ReportsPrismaRepository,
  type BillPageFilter,
  type BillPageRecord,
  type BillPaymentRecord,
  type BillRowRecord,
  type DiscountOnlyTotal,
  type MethodTotalRecord,
  type RefundsByMethodRecord,
} from '../infrastructure/reports.prisma.repository';
import { csvStream, type CsvCell } from './report-csv';
import {
  EN_BILL_PAYMENT_STATUS_LABELS,
  EN_CSV_HEADERS,
  EN_METHOD_LABELS,
  EN_RECEIPT_LABELS,
  localizeCaja,
  normalizeReportLocale,
  reportLiterals,
  translateExact,
  type ReportLocale,
} from './report-text-en';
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
  hasClosureFilters,
  MAX_PAGE_LIMIT,
  METHOD_KEYS,
  METHOD_LABELS,
  UNCLASSIFIED_METHOD,
  type KeysetCursor,
  type MethodAmount,
  type MethodKey,
  type ReportScope,
  type SalesOrderBy,
  type SortDirection,
} from './report-types';

export type SalesByOrderQuery = ReportScopeQuery & {
  minTotal?: number;
  maxTotal?: number;
  orderBy?: SalesOrderBy;
  direction?: SortDirection;
  cursor?: string;
  limit?: number;
};

const CURSOR_KINDS: Record<SalesOrderBy, CursorValueKind> = {
  closedAt: 'timestamp',
  total: 'number',
  tip: 'number',
  orderNumber: 'text',
};

export type PaymentStatusLabel =
  'Pagado' | 'Mixto' | 'Parcial' | 'Abandonada con pago';

export type SalesByOrderRow = {
  billId: string;
  closedAt: string;
  orderNumber: string;
  caja: string;
  table: string | null;
  zone: string | null;
  waiter: string | null;
  cashier: string | null;
  guests: number | null;
  billStatus: string;
  paymentStatus: PaymentStatusLabel;
  total: string;
  discounts: string;
  payable: string;
  tip: string;
  paymentsCount: number;
  billNumber: string | null;
  receipt: string | null;
  receiptNumber: string | null;
  refunded: string;
  tipRefunded: string;
  net: string;
  netAmount: string;
  exemptAmount: string;
  vatAmount: string;
  refundStatus: 'NONE' | 'PARTIAL' | 'FULL';
  methods: MethodAmount[];
};

export type SalesByOrderTotals = {
  bills: number;
  partialCollections: { bills: number; amount: string };
  discountOnly: { bills: number; amount: string };
  paymentsCount: number;
  total: string;
  discounts: string;
  payable: string;
  tip: string;
  refunded: string;
  tipRefunded: string;
  net: string;
  netAmount: string;
  exemptAmount: string;
  vatAmount: string;
  methods: MethodAmount[];
  otherPeriod: {
    included: boolean;
    refunded: string;
    tipRefunded: string;
    methods: MethodAmount[];
  };
};

export type SalesByOrderResponse = {
  from: string;
  to: string;
  timeZone: string;
  businessDayStartHour: number;
  cashierId: string | null;
  orderBy: SalesOrderBy;
  direction: SortDirection;
  rows: SalesByOrderRow[];
  totals: SalesByOrderTotals;
  nextCursor: string | null;
  limit: number;
};

export function sortValueOf(
  bill: BillPageRecord,
  orderBy: SalesOrderBy,
): string {
  switch (orderBy) {
    case 'total':
      return new Prisma.Decimal(bill.bill_total).toFixed(2);
    case 'tip':
      return new Prisma.Decimal(bill.bill_tip).toFixed(2);
    case 'orderNumber':
      return bill.order_key;
    default:
      return bill.closed_at.toISOString();
  }
}

export type CsvDownload = { filename: string; stream: Readable };

const ZERO = new Prisma.Decimal(0);
const money = (value: Prisma.Decimal.Value): string =>
  new Prisma.Decimal(value).toFixed(0);

export const RECEIPT_LABELS: Record<string, string> = {
  BOLETA_AFECTA: 'Boleta afecta',
  BOLETA_EXENTA: 'Boleta exenta',
};

function vatStrings(netOfRefunds: Prisma.Decimal) {
  const vat = computeVatBreakdown(netOfRefunds);

  return {
    netAmount: money(vat.netAmount),
    exemptAmount: money(vat.exemptAmount),
    vatAmount: money(vat.vatAmount),
  };
}

function emptyMethodSums(): Record<MethodKey, Prisma.Decimal> {
  return Object.fromEntries(
    METHOD_KEYS.map((method) => [method, ZERO]),
  ) as Record<MethodKey, Prisma.Decimal>;
}

function toMethodAmounts(
  sums: Record<MethodKey, Prisma.Decimal>,
  sparse = false,
): MethodAmount[] {
  return METHOD_KEYS.filter((method) => !sparse || !sums[method].isZero()).map(
    (method) => ({
      method,
      amount: money(sums[method]),
    }),
  );
}

function methodKeyOf(method: string | null): MethodKey {
  return (method ?? UNCLASSIFIED_METHOD) as MethodKey;
}

export const BILL_STATUS_PAID = 'PAID';

function paymentStatusOf(
  billStatus: string,
  distinctMethods: number,
): PaymentStatusLabel {
  if (billStatus === 'ABANDONED') {
    return 'Abandonada con pago';
  }

  if (billStatus !== BILL_STATUS_PAID) {
    return 'Parcial';
  }

  return distinctMethods > 1 ? 'Mixto' : 'Pagado';
}

function describeCaja(payments: BillPaymentRecord[]): string {
  const labels = new Set<string>();

  for (const payment of payments) {
    if (payment.staff_name) {
      labels.add(payment.staff_name);
    } else if (payment.source === 'WEB_QR') {
      labels.add(CAJA_ONLINE_LABEL);
    } else {
      labels.add(CAJA_UNASSIGNED_LABEL);
    }
  }

  return labels.size > 0 ? [...labels].join(', ') : CAJA_UNASSIGNED_LABEL;
}

export function buildSalesByOrderRow(
  bill: BillRowRecord,
  payments: BillPaymentRecord[],
): SalesByOrderRow {
  const sums = emptyMethodSums();
  let total = ZERO;
  let tip = ZERO;
  let refunded = ZERO;
  let tipRefunded = ZERO;

  for (const payment of payments) {
    const paymentTip = new Prisma.Decimal(payment.tip_amount);
    const consumption = new Prisma.Decimal(payment.amount).sub(paymentTip);
    const paymentRefunded = new Prisma.Decimal(payment.refunded ?? 0);
    const key = methodKeyOf(payment.method);

    sums[key] = sums[key].add(consumption.sub(paymentRefunded));
    total = total.add(consumption);
    tip = tip.add(paymentTip);
    refunded = refunded.add(paymentRefunded);
    tipRefunded = tipRefunded.add(payment.refunded_tip ?? 0);
  }

  const refundStatus = refunded.add(tipRefunded).isZero()
    ? 'NONE'
    : total.gt(0) && refunded.gte(total)
      ? 'FULL'
      : 'PARTIAL';

  const cashiers = [
    ...new Set(
      payments
        .map((payment) => payment.staff_name)
        .filter((name): name is string => name !== null),
    ),
  ];
  const distinctMethods = new Set(
    payments.map((payment) => methodKeyOf(payment.method)),
  );

  const discount = new Prisma.Decimal(bill.discount_amount ?? 0);

  return {
    billId: bill.id,
    closedAt: bill.closed_at.toISOString(),
    orderNumber:
      bill.ticket_number?.toString() ?? bill.id.slice(-6).toUpperCase(),
    caja: describeCaja(payments),
    table: bill.table_name,
    zone: bill.zone_name,
    waiter: bill.waiter_name,
    cashier: cashiers.length > 0 ? cashiers.join(', ') : null,
    guests: bill.guest_count,
    billStatus: bill.bill_status ?? BILL_STATUS_PAID,
    paymentStatus: paymentStatusOf(
      bill.bill_status ?? BILL_STATUS_PAID,
      distinctMethods.size,
    ),
    total: money(total.add(discount)),
    discounts: money(discount),
    payable: money(total),
    tip: money(tip),
    paymentsCount: payments.length,
    billNumber: bill.bill_number?.toString() ?? null,
    receipt: bill.receipt_type
      ? (RECEIPT_LABELS[bill.receipt_type] ?? bill.receipt_type)
      : null,
    receiptNumber: bill.receipt_folio?.toString() ?? null,
    refunded: money(refunded),
    tipRefunded: money(tipRefunded),
    net: money(total.sub(refunded)),
    ...vatStrings(total.sub(refunded)),
    refundStatus,
    methods: toMethodAmounts(sums, true),
  };
}

export function buildSalesByOrderTotals(
  billCount: number,
  methodTotals: MethodTotalRecord[],
  allRefundsByMethod: RefundsByMethodRecord[] | null = null,
  discountOnly: DiscountOnlyTotal = { bills: 0, amount: ZERO },
): SalesByOrderTotals {
  const sums = emptyMethodSums();
  const rowRefunds = emptyMethodSums();
  const otherSums = emptyMethodSums();
  let total = ZERO;
  let tip = ZERO;
  let rowsRefunded = ZERO;
  let rowsTipRefunded = ZERO;
  let paymentsCount = 0;
  const discounts = new Prisma.Decimal(methodTotals[0]?.discounts ?? 0).add(
    discountOnly.amount,
  );

  for (const record of methodTotals) {
    const key = methodKeyOf(record.method);
    const consumption = new Prisma.Decimal(record.consumption);
    const refunded = new Prisma.Decimal(record.refunded ?? 0);

    sums[key] = sums[key].add(consumption.sub(refunded));
    rowRefunds[key] = rowRefunds[key].add(refunded);
    total = total.add(consumption);
    tip = tip.add(record.tip);
    rowsRefunded = rowsRefunded.add(refunded);
    rowsTipRefunded = rowsTipRefunded.add(record.refunded_tip ?? 0);
    paymentsCount += record.payments;
  }

  let otherRefunded = ZERO;
  let otherTipRefunded = ZERO;

  if (allRefundsByMethod) {
    const allTips = emptyMethodSums();

    for (const record of allRefundsByMethod) {
      const key = methodKeyOf(record.method);

      otherSums[key] = otherSums[key].add(record.consumption);
      allTips[key] = allTips[key].add(record.tip);
    }

    let rowsTipByMethod = ZERO;

    for (const method of METHOD_KEYS) {
      const other = otherSums[method].sub(rowRefunds[method]);

      otherSums[method] = other;
      sums[method] = sums[method].sub(other);
      otherRefunded = otherRefunded.add(other);
      rowsTipByMethod = rowsTipByMethod.add(allTips[method]);
    }

    otherTipRefunded = rowsTipByMethod.sub(rowsTipRefunded);
  }

  const refunded = rowsRefunded.add(otherRefunded);

  return {
    bills: billCount,
    partialCollections: {
      bills: methodTotals[0]?.partial_bills ?? 0,
      amount: money(methodTotals[0]?.partial_amount ?? 0),
    },
    discountOnly: {
      bills: discountOnly.bills,
      amount: money(discountOnly.amount),
    },
    paymentsCount,
    total: money(total.add(discounts)),
    discounts: money(discounts),
    payable: money(total),
    tip: money(tip),
    refunded: money(refunded),
    tipRefunded: money(rowsTipRefunded.add(otherTipRefunded)),
    net: money(total.sub(refunded)),
    ...vatStrings(total.sub(refunded)),
    methods: toMethodAmounts(sums),
    otherPeriod: {
      included: allRefundsByMethod !== null,
      refunded: money(otherRefunded),
      tipRefunded: money(otherTipRefunded),
      methods: toMethodAmounts(otherSums),
    },
  };
}

export const SALES_BY_ORDER_CSV_HEADERS = [
  'Fecha cierre',
  'Comanda',
  'Caja',
  'Mesa',
  'Zona',
  'Mesero',
  'Cajero',
  'Comensales',
  'Pago',
  'Total',
  'Descuentos',
  'A pagar',
  'Propina',
  'N° pagos',
  'Boleta',
  'N° boleta',
  'Reembolsado',
  'Propina reembolsada',
  'Neto',
  'Neto sin IVA',
  'Exento',
  'IVA',
  'N° cuenta',
  ...METHOD_KEYS.map((method) => METHOD_LABELS[method]),
];

export function salesByOrderCsvHeaders(locale: ReportLocale): string[] {
  return locale === 'en'
    ? [
        ...EN_CSV_HEADERS.salesByOrder,
        ...METHOD_KEYS.map((method) => EN_METHOD_LABELS[method]),
      ]
    : SALES_BY_ORDER_CSV_HEADERS;
}

function salesRowToCsv(
  row: SalesByOrderRow,
  timeZone: string,
  locale: ReportLocale,
): CsvCell[] {
  return [
    formatZonedDateTime(new Date(row.closedAt), timeZone),
    row.orderNumber,
    localizeCaja(locale, row.caja),
    row.table,
    row.zone,
    row.waiter,
    row.cashier,
    row.guests,
    translateExact(locale, EN_BILL_PAYMENT_STATUS_LABELS, row.paymentStatus),
    Number(row.total),
    Number(row.discounts),
    Number(row.payable),
    Number(row.tip),
    row.paymentsCount,
    translateExact(locale, EN_RECEIPT_LABELS, row.receipt),
    row.receiptNumber,
    Number(row.refunded),
    Number(row.tipRefunded),
    Number(row.net),
    Number(row.netAmount),
    Number(row.exemptAmount),
    Number(row.vatAmount),
    row.billNumber,
    ...METHOD_KEYS.map((method) =>
      Number(row.methods.find((entry) => entry.method === method)?.amount ?? 0),
    ),
  ];
}

function salesDiscountOnlyToCsv(
  totals: SalesByOrderTotals,
  locale: ReportLocale,
): CsvCell[] | null {
  const { discountOnly } = totals;

  if (discountOnly.bills === 0 && Number(discountOnly.amount) === 0) {
    return null;
  }

  return [
    reportLiterals(locale).discountOnly,
    discountOnly.bills,
    '',
    '',
    '',
    '',
    '',
    null,
    '',
    Number(discountOnly.amount),
    Number(discountOnly.amount),
    0,
    ...Array<CsvCell>(SALES_BY_ORDER_CSV_HEADERS.length - 12).fill(''),
  ];
}

function salesOtherPeriodToCsv(
  totals: SalesByOrderTotals,
  locale: ReportLocale,
): CsvCell[] | null {
  const other = totals.otherPeriod;

  if (
    !other.included ||
    (Number(other.refunded) === 0 && Number(other.tipRefunded) === 0)
  ) {
    return null;
  }

  return [
    reportLiterals(locale).otherPeriod,
    '',
    '',
    '',
    '',
    '',
    '',
    null,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    Number(other.refunded),
    Number(other.tipRefunded),
    -Number(other.refunded),
    '',
    '',
    '',
    '',
    ...other.methods.map((entry) => -Number(entry.amount)),
  ];
}

function salesTotalsToCsv(
  totals: SalesByOrderTotals,
  locale: ReportLocale,
): CsvCell[] {
  return [
    reportLiterals(locale).total,
    totals.bills,
    '',
    '',
    '',
    '',
    '',
    null,
    '',
    Number(totals.total),
    Number(totals.discounts),
    Number(totals.payable),
    Number(totals.tip),
    totals.paymentsCount,
    '',
    '',
    Number(totals.refunded),
    Number(totals.tipRefunded),
    Number(totals.net),
    Number(totals.netAmount),
    Number(totals.exemptAmount),
    Number(totals.vatAmount),
    '',
    ...totals.methods.map((entry) => Number(entry.amount)),
  ];
}

@Injectable()
export class GetSalesByOrderService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly reportsRepository: ReportsPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: SalesByOrderQuery,
  ): Promise<SalesByOrderResponse> {
    const scope = await this.resolveScope(authUser, branchId, query, false);
    const filter = this.toFilter(scope, query);
    const limit = Math.min(query.limit ?? DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT);

    const [page, methodTotals, otherPeriod, discountOnly] = await Promise.all([
      this.loadPage(
        filter,
        decodeCursor(query.cursor, CURSOR_KINDS[filter.orderBy]),
        limit,
      ),
      this.reportsRepository.findMethodTotals(filter),
      this.loadAllRefunds(filter),
      this.reportsRepository.findDiscountOnlyTotal(filter),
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
      totals: buildSalesByOrderTotals(
        methodTotals[0]?.bills ?? 0,
        methodTotals,
        otherPeriod,
        discountOnly,
      ),
      nextCursor: page.nextCursor,
      limit,
    };
  }

  async executeCsv(
    authUser: JwtPayload,
    branchId: string,
    query: SalesByOrderQuery,
  ): Promise<CsvDownload> {
    const locale = normalizeReportLocale(query.locale);
    const scope = await this.resolveScope(authUser, branchId, query, true);
    const filter = this.toFilter(scope, query);
    const [methodTotals, otherPeriod, discountOnly] = await Promise.all([
      this.reportsRepository.findMethodTotals(filter),
      this.loadAllRefunds(filter),
      this.reportsRepository.findDiscountOnlyTotal(filter),
    ]);
    const totals = buildSalesByOrderTotals(
      methodTotals[0]?.bills ?? 0,
      methodTotals,
      otherPeriod,
      discountOnly,
    );

    return {
      filename: `cierre-ventas_${branchId}_${scope.from}_${scope.to}.csv`,
      stream: csvStream(
        salesByOrderCsvHeaders(locale),
        this.csvLines(filter, scope.timeZone, totals, locale),
      ),
    };
  }

  private loadAllRefunds(
    filter: BillPageFilter,
  ): Promise<RefundsByMethodRecord[] | null> {
    return hasClosureFilters(filter)
      ? Promise.resolve(null)
      : this.reportsRepository.findRefundsByMethod(filter);
  }

  private resolveScope(
    authUser: JwtPayload,
    branchId: string,
    query: SalesByOrderQuery,
    forCsv: boolean,
  ): Promise<ReportScope> {
    return this.scopeService.resolve(
      authUser,
      branchId,
      {
        ...query,
        minAmount: query.minTotal,
        maxAmount: query.maxTotal,
      },
      { forCsv },
    );
  }

  private async *csvLines(
    filter: BillPageFilter,
    timeZone: string,
    totals: SalesByOrderTotals,
    locale: ReportLocale,
  ): AsyncGenerator<CsvCell[]> {
    let cursor: KeysetCursor | null = null;

    do {
      const page = await this.loadPage(filter, cursor, CSV_BATCH_SIZE);

      for (const row of page.rows) {
        yield salesRowToCsv(row, timeZone, locale);
      }

      cursor = decodeCursor(
        page.nextCursor ?? undefined,
        CURSOR_KINDS[filter.orderBy],
      );
    } while (cursor !== null);

    const discountOnlyRow = salesDiscountOnlyToCsv(totals, locale);

    if (discountOnlyRow) {
      yield discountOnlyRow;
    }

    const otherPeriodRow = salesOtherPeriodToCsv(totals, locale);

    if (otherPeriodRow) {
      yield otherPeriodRow;
    }

    yield salesTotalsToCsv(totals, locale);
  }

  private toFilter(
    scope: ReportScope,
    query: SalesByOrderQuery,
  ): BillPageFilter {
    return {
      ...scope.filters,
      branchId: scope.branchId,
      start: scope.start,
      end: scope.end,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      cashierId: scope.cashierId,
      methods: scope.methods,
      orderBy: query.orderBy ?? 'closedAt',
      direction: query.direction ?? 'desc',
    };
  }

  private async loadPage(
    filter: BillPageFilter,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<{ rows: SalesByOrderRow[]; nextCursor: string | null }> {
    const fetched = await this.reportsRepository.findBillPage(
      filter,
      cursor,
      limit + 1,
    );
    const hasMore = fetched.length > limit;
    const bills = hasMore ? fetched.slice(0, limit) : fetched;
    const last = bills[bills.length - 1];

    return {
      rows: bills.map((bill) => buildSalesByOrderRow(bill, bill.payments)),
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
