import { ForbiddenException, Injectable } from '@nestjs/common';
import { formatZonedDateTime } from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ReportsInsightsPrismaRepository,
  type OpenTabKind,
  type OpenTabRecord,
  type OpenTabsFilter,
} from '../infrastructure/reports-insights.prisma.repository';
import type { CsvDownload } from './get-sales-by-order.service';
import type { CsvCell } from './report-csv';
import { money, rowsCsv } from './insights-shared';
import {
  CLOSE_REASON_LABELS,
  OPEN_TAB_KIND_FILE_SLUGS,
  TAB_STATUS_LABELS,
  labelOf,
} from './report-labels';
import { parseReportFilters } from './report-filters';
import {
  EN_CLOSE_REASON_LABELS,
  EN_CSV_HEADERS,
  EN_TAB_STATUS_LABELS,
  normalizeReportLocale,
  reportLiterals,
} from './report-text-en';
import {
  ReportScopeService,
  type ReportScopeQuery,
} from './report-scope.service';

export const OPEN_TAB_ALERT_MINUTES = 180;
export const MAX_OPEN_TAB_ROWS = 500;
export const MAX_OPEN_TAB_CSV_ROWS = 10000;
export const OPEN_TABS_TRUNCATED_ROW =
  'RESULTADO TRUNCADO: refina el rango o los filtros';

export type OpenTabsQuery = Pick<
  ReportScopeQuery,
  'from' | 'to' | 'waiterId' | 'tableId' | 'zoneId' | 'locale'
> & { kind?: OpenTabKind };

export type OpenTabRow = {
  sessionId: string;
  billId: string | null;
  orderNumber: string;
  table: string;
  zone: string | null;
  waiter: string | null;
  customerLabel: string | null;
  isCounter: boolean;
  guests: number | null;
  sessionStatus: string;
  billStatus: string | null;
  openedAt: string;
  endedAt: string | null;
  ageMinutes: number;
  total: string;
  paid: string;
  pending: string;
  discount: string;
  alert: boolean;
  closeReason: string | null;
  cancelledOrders: number | null;
  cancelledAmount: string | null;
};

export type OpenTabsResponse = {
  kind: OpenTabKind;
  from: string | null;
  to: string | null;
  timeZone: string;
  alertAfterMinutes: number;
  rows: OpenTabRow[];
  truncated: boolean;
  totals: { count: number; pending: string; alerts: number };
};

export const OPEN_TABS_CSV_HEADERS = [
  'Comanda',
  'Mesa',
  'Zona',
  'Mesero',
  'Cliente',
  'Comensales',
  'Estado',
  'Apertura',
  'Cierre',
  'Minutos',
  'Total',
  'Pagado',
  'Pendiente',
  'Alerta',
  'Motivo',
  'Pedidos anulados',
  'Monto anulado',
];

export function buildOpenTabRow(
  record: OpenTabRecord,
  kind: OpenTabKind,
  now: Date,
): OpenTabRow {
  const reference = record.ended_at ?? now;
  const ageMinutes = Math.max(
    0,
    Math.floor((reference.getTime() - record.opened_at.getTime()) / 60000),
  );

  return {
    sessionId: record.session_id,
    billId: record.bill_id,
    orderNumber:
      record.ticket_number?.toString() ??
      (record.bill_id ?? record.session_id).slice(-6).toUpperCase(),
    table: record.table_name,
    zone: record.zone_name,
    waiter: record.waiter_name,
    customerLabel: record.customer_label,
    isCounter: record.is_counter,
    guests: record.guest_count,
    sessionStatus: record.session_status,
    billStatus: record.bill_status,
    openedAt: record.opened_at.toISOString(),
    endedAt: record.ended_at?.toISOString() ?? null,
    ageMinutes,
    total: money(record.total),
    paid: money(record.paid),
    pending: money(record.pending),
    discount: money(record.discount ?? 0),
    alert: kind === 'open' && ageMinutes > OPEN_TAB_ALERT_MINUTES,
    closeReason: record.close_reason,
    cancelledOrders: record.cancelled_orders,
    cancelledAmount:
      record.cancelled_amount === null ? null : money(record.cancelled_amount),
  };
}

@Injectable()
export class GetOpenTabsService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly insightsRepository: ReportsInsightsPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: OpenTabsQuery,
  ): Promise<OpenTabsResponse> {
    return this.load(authUser, branchId, query, false);
  }

  async executeCsv(
    authUser: JwtPayload,
    branchId: string,
    query: OpenTabsQuery,
  ): Promise<CsvDownload> {
    const response = await this.load(authUser, branchId, query, true);
    const { rows } = response;
    const locale = normalizeReportLocale(query.locale);
    const english = locale === 'en';
    const literals = reportLiterals(locale);
    const headers = english ? EN_CSV_HEADERS.openTabs : OPEN_TABS_CSV_HEADERS;
    const lines: CsvCell[][] = rows.map((row) => [
      row.orderNumber,
      row.table,
      row.zone,
      row.waiter,
      row.customerLabel,
      row.guests,
      labelOf(
        english ? EN_TAB_STATUS_LABELS : TAB_STATUS_LABELS,
        row.billStatus ?? row.sessionStatus,
      ),
      formatZonedDateTime(new Date(row.openedAt), response.timeZone),
      row.endedAt
        ? formatZonedDateTime(new Date(row.endedAt), response.timeZone)
        : null,
      row.ageMinutes,
      Number(row.total),
      Number(row.paid),
      Number(row.pending),
      row.alert ? literals.yes : literals.no,
      labelOf(
        english ? EN_CLOSE_REASON_LABELS : CLOSE_REASON_LABELS,
        row.closeReason,
      ),
      row.cancelledOrders,
      row.cancelledAmount === null ? null : Number(row.cancelledAmount),
    ]);

    if (response.truncated) {
      lines.push([literals.truncated, ...headers.slice(1).map(() => null)]);
    }

    return rowsCsv(
      `cuentas-${OPEN_TAB_KIND_FILE_SLUGS[response.kind] ?? response.kind}_${branchId}.csv`,
      headers,
      lines,
    );
  }

  private async load(
    authUser: JwtPayload,
    branchId: string,
    query: OpenTabsQuery,
    forCsv: boolean,
  ): Promise<OpenTabsResponse> {
    const kind = query.kind ?? 'open';
    const maxRows = forCsv ? MAX_OPEN_TAB_CSV_ROWS : MAX_OPEN_TAB_ROWS;
    const now = new Date();
    let timeZone: string;
    let from: string | null = null;
    let to: string | null = null;
    let start = now;
    let end = now;
    let filters = parseReportFilters(query);

    if (kind === 'open') {
      const access = await this.scopeService.resolveAccess(authUser, branchId);

      if (access.cashierScoped) {
        throw new ForbiddenException(
          'Solo ADMIN y SUPERVISOR pueden ver las cuentas abiertas.',
        );
      }

      timeZone = access.timeZone;
    } else {
      const scope = await this.scopeService.resolve(authUser, branchId, query, {
        forCsv,
        fullAccessOnly: true,
      });

      timeZone = scope.timeZone;
      from = scope.from;
      to = scope.to;
      start = scope.start;
      end = scope.end;
      filters = scope.filters;
    }

    const filter: OpenTabsFilter = {
      kind,
      branchId,
      start,
      end,
      waiterId: filters.waiterId,
      tableId: filters.tableId,
      zoneId: filters.zoneId,
      limit: maxRows + 1,
      now,
      alertAfterMinutes: OPEN_TAB_ALERT_MINUTES,
    };
    const records = await this.insightsRepository.findOpenTabs(filter);
    const truncated = records.length > maxRows;
    const rows = records
      .slice(0, maxRows)
      .map((record) => buildOpenTabRow(record, kind, now));
    const [first] = records;

    return {
      kind,
      from,
      to,
      timeZone,
      alertAfterMinutes: OPEN_TAB_ALERT_MINUTES,
      rows,
      truncated,
      totals: first
        ? {
            count: Number(first.total_count),
            pending: money(first.total_pending),
            alerts: Number(first.total_alerts),
          }
        : { count: 0, pending: money(0), alerts: 0 },
    };
  }
}
