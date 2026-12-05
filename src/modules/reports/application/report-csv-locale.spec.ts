import { LoginProfileType } from '../../auth/dto/login.dto';
import type { DailyZPrismaRepository } from '../infrastructure/daily-z.prisma.repository';
import type { ReportsInsightsPrismaRepository } from '../infrastructure/reports-insights.prisma.repository';
import {
  CASH_SESSIONS_CSV_HEADERS,
  GetCashSessionsReportService,
} from './get-cash-sessions-report.service';
import {
  GetOpenTabsService,
  OPEN_TABS_CSV_HEADERS,
  OPEN_TABS_TRUNCATED_ROW,
} from './get-open-tabs.service';
import {
  GetSalesByMethodService,
  SALES_BY_METHOD_CSV_HEADERS,
} from './get-sales-by-method.service';
import {
  GetSalesByStaffService,
  SALES_BY_STAFF_CSV_HEADERS,
} from './get-sales-by-staff.service';
import {
  GetSalesByTimeService,
  SALES_BY_TIME_CSV_HEADERS,
} from './get-sales-by-time.service';
import {
  GetSummaryKpisService,
  SUMMARY_KPIS_CSV_HEADERS,
} from './get-summary-kpis.service';
import {
  GetTipsReportService,
  TIPS_CSV_HEADERS,
} from './get-tips-report.service';
import type { ReportScopeService } from './report-scope.service';
import { EN_CSV_HEADERS } from './report-text-en';
import { EMPTY_FILTERS, type ReportScope } from './report-types';

const BOM = String.fromCharCode(0xfeff);
const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const scope: ReportScope = {
  branchId: 'branch-1',
  timeZone: 'America/Santiago',
  businessDayStartHour: 0,
  from: '2026-07-14',
  to: '2026-07-15',
  start: new Date('2026-07-14T04:00:00.000Z'),
  end: new Date('2026-07-16T04:00:00.000Z'),
  cashierId: null,
  methods: [],
  cashierScoped: false,
  filters: EMPTY_FILTERS,
};

async function read(stream: AsyncIterable<unknown>): Promise<string> {
  const chunks: string[] = [];

  for await (const chunk of stream) {
    chunks.push(String(chunk));
  }

  return chunks.join('');
}

const linesOf = (text: string) =>
  text.split('\r\n').filter((line) => line.length > 0);

describe('CSV locale', () => {
  const resolve = jest.fn();
  const resolveAccess = jest.fn();
  const repository = {
    findMethodBreakdown: jest.fn(),
    findWaiterBreakdown: jest.fn(),
    findCashierBreakdown: jest.fn(),
    findHourWeekday: jest.fn(),
    findPeriodBuckets: jest.fn(),
    findTipsByWaiterDay: jest.fn(),
    findTipPayouts: jest.fn(),
    findOpenTabs: jest.fn(),
    findKpiTotals: jest.fn(),
    countPhysicalTables: jest.fn(),
  };
  const findCashSessions = jest.fn();
  const scopeService = {
    resolve,
    resolveAccess,
  } as unknown as ReportScopeService;
  const insights = repository as unknown as ReportsInsightsPrismaRepository;

  beforeEach(() => {
    jest.resetAllMocks();
    resolve.mockResolvedValue(scope);
    resolveAccess.mockResolvedValue({
      timeZone: 'America/Santiago',
      cashierScoped: false,
    });
  });

  async function variants(
    run: (locale?: string) => Promise<{ stream: AsyncIterable<unknown> }>,
  ) {
    const [none, es, en] = await Promise.all(
      [undefined, 'es', 'en'].map(async (locale) =>
        read((await run(locale)).stream),
      ),
    );

    return { none, es, en };
  }

  it('sales by method: es and no locale are identical, en translates headers, methods and total', async () => {
    repository.findMethodBreakdown.mockResolvedValue([
      {
        method: 'CASH',
        payments: 2,
        bills: 2,
        amount: '3000',
        tip: '0',
        refunded: '0',
      },
      {
        method: 'CREDIT_CARD',
        payments: 1,
        bills: 1,
        amount: '1000',
        tip: '0',
        refunded: '0',
      },
    ]);
    const service = new GetSalesByMethodService(scopeService, insights);
    const { none, es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { locale }),
    );

    expect(es).toBe(none);
    expect(linesOf(es)[0]).toBe(BOM + SALES_BY_METHOD_CSV_HEADERS.join(';'));
    expect(linesOf(en)).toEqual([
      BOM + EN_CSV_HEADERS.byMethod.join(';'),
      'Cash;2;3000;0;0;3000;75',
      'Credit card;1;1000;0;0;1000;25',
      'TOTAL;3;4000;0;0;4000;100',
    ]);
  });

  it('sales by staff: translates headers and the unassigned and online sentinels but never a real name', async () => {
    repository.findWaiterBreakdown.mockResolvedValue([
      {
        staff_id: 'w1',
        online: false,
        name: 'Nota',
        bills: 1,
        guests: 2,
        amount: '5000',
        tip: '500',
        refunded: '0',
      },
      {
        staff_id: null,
        online: false,
        name: null,
        bills: 1,
        guests: 1,
        amount: '1000',
        tip: '0',
        refunded: '0',
      },
    ]);
    const service = new GetSalesByStaffService(scopeService, insights);
    const { none, es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { locale }),
    );
    const esLines = linesOf(es);
    const enLines = linesOf(en);

    expect(es).toBe(none);
    expect(esLines[0]).toBe(BOM + SALES_BY_STAFF_CSV_HEADERS.join(';'));
    expect(esLines.some((line) => line.startsWith('Sin asignar;'))).toBe(true);
    expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.byStaff.join(';'));
    expect(enLines.some((line) => line.startsWith('Unassigned;'))).toBe(true);
    expect(enLines.some((line) => line.startsWith('Nota;'))).toBe(true);
    expect(enLines[enLines.length - 1].startsWith('TOTAL;')).toBe(true);
    expect(enLines).toHaveLength(esLines.length);
  });

  it('sales by time: weekday rows use English day names and keep the numbers', async () => {
    repository.findHourWeekday.mockResolvedValue([
      {
        weekday: 1,
        hour: 12,
        bills: 1,
        guests: 2,
        amount: '5000',
        tip: '0',
        refunded: '0',
      },
    ]);
    const service = new GetSalesByTimeService(scopeService, insights);
    const { none, es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { bucket: 'weekday', locale }),
    );
    const esLines = linesOf(es);
    const enLines = linesOf(en);

    expect(es).toBe(none);
    expect(esLines[0]).toBe(BOM + SALES_BY_TIME_CSV_HEADERS.join(';'));
    expect(esLines[1].startsWith('Lunes;')).toBe(true);
    expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.byTime.join(';'));
    expect(enLines.slice(1, 8).map((line) => line.split(';')[0])).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
    expect(enLines[1].split(';').slice(1)).toEqual(
      esLines[1].split(';').slice(1),
    );
  });

  it('sales by time: hour buckets are identical in both languages', async () => {
    repository.findHourWeekday.mockResolvedValue([]);
    const service = new GetSalesByTimeService(scopeService, insights);
    const { es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { bucket: 'hour', locale }),
    );

    expect(linesOf(es).slice(1)).toEqual(linesOf(en).slice(1));
  });

  it('tips: translates headers, payout status and total', async () => {
    repository.findTipsByWaiterDay.mockResolvedValue([
      {
        staff_id: 'w1',
        name: 'Ana',
        day: '2026-07-14',
        bills: 1,
        sales: '10000',
        tip: '1000',
        returned: '0',
      },
    ]);
    repository.findTipPayouts.mockResolvedValue([]);
    const service = new GetTipsReportService(scopeService, insights);
    const { none, es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { locale }),
    );
    const esLines = linesOf(es);
    const enLines = linesOf(en);

    expect(es).toBe(none);
    expect(esLines[0]).toBe(BOM + TIPS_CSV_HEADERS.join(';'));
    expect(esLines[1]).toContain('Sin propinas con tarjeta');
    expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.tips.join(';'));
    expect(enLines[1]).toContain('No card tips');
    expect(enLines[1].startsWith('Ana;1;10000;1000;')).toBe(true);
    expect(enLines[enLines.length - 1].startsWith('TOTAL;')).toBe(true);
  });

  it('summary kpis: translates indicators and headers', async () => {
    repository.countPhysicalTables.mockResolvedValue(0);
    repository.findKpiTotals.mockResolvedValue({
      bills: 2,
      table_bills: 2,
      guests: 4,
      gross: '10000',
      tip: '1000',
      refunded: '0',
    });
    const service = new GetSummaryKpisService(scopeService, insights);
    const { none, es, en } = await variants((locale) =>
      service.executeCsv(authUser, 'branch-1', { compare: 'previous', locale }),
    );
    const esLines = linesOf(es);
    const enLines = linesOf(en);

    expect(es).toBe(none);
    expect(esLines[0]).toBe(BOM + SUMMARY_KPIS_CSV_HEADERS.join(';'));
    expect(esLines[3]).toBe('Venta neta;10000;10000;0;0');
    expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.kpis.join(';'));
    expect(enLines[3]).toBe('Net sales;10000;10000;0;0');
    expect(enLines[8]).toMatch(/^Table turnover per day;/);
  });

  describe('open tabs', () => {
    const record = (overrides: Record<string, unknown> = {}) => ({
      session_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
      bill_id: null,
      ticket_number: 1,
      is_counter: false,
      customer_label: null,
      guest_count: 2,
      session_status: 'OPEN',
      bill_status: 'PARTIALLY_PAID',
      table_name: 'Barra',
      zone_name: 'Barra',
      waiter_name: 'Nota',
      opened_at: new Date('2026-07-14T16:00:00.000Z'),
      ended_at: null,
      close_reason: null,
      total: 5000,
      paid: 1000,
      pending: 4000,
      cancelled_orders: null,
      cancelled_amount: null,
      total_count: 1,
      total_pending: 4000,
      total_alerts: 1,
      ...overrides,
    });

    it('translates headers, status, alert and keeps user text intact', async () => {
      repository.findOpenTabs.mockResolvedValue([
        record({ close_reason: 'auto-expired' }),
      ]);
      const service = new GetOpenTabsService(scopeService, insights);
      const { none, es, en } = await variants((locale) =>
        service.executeCsv(authUser, 'branch-1', { kind: 'open', locale }),
      );
      const esLines = linesOf(es);
      const enLines = linesOf(en);

      expect(es).toBe(none);
      expect(esLines[0]).toBe(BOM + OPEN_TABS_CSV_HEADERS.join(';'));
      expect(esLines[1]).toContain(';Pago parcial;');
      expect(esLines[1]).toContain(';Cierre automático por inactividad;');
      expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.openTabs.join(';'));
      expect(enLines[1]).toContain(';Partially paid;');
      expect(enLines[1]).toContain(';Automatic close due to inactivity;');
      expect(enLines[1]).toContain(';Barra;Barra;Nota;');
      expect(enLines[1].split(';')).toHaveLength(esLines[1].split(';').length);
    });

    it('writes the truncated marker in the requested language', async () => {
      repository.findOpenTabs.mockResolvedValue(
        Array.from({ length: 10001 }, () => record()),
      );
      const service = new GetOpenTabsService(scopeService, insights);
      const es = linesOf(
        await read(
          (
            await service.executeCsv(authUser, 'branch-1', {
              kind: 'open',
              locale: 'es',
            })
          ).stream,
        ),
      );
      const en = linesOf(
        await read(
          (
            await service.executeCsv(authUser, 'branch-1', {
              kind: 'open',
              locale: 'en',
            })
          ).stream,
        ),
      );

      expect(es[es.length - 1]).toContain(OPEN_TABS_TRUNCATED_ROW);
      expect(en[en.length - 1]).toContain(
        'TRUNCATED RESULT: narrow the range or the filters',
      );
    });
  });

  describe('cash sessions', () => {
    const session = (id: string, overrides: Record<string, unknown> = {}) => ({
      id,
      register_label: 'Caja 1',
      staff_id: 's1',
      name: 'Ana',
      opened_at: new Date('2026-07-14T12:00:00.000Z'),
      forced: false,
      closing_note: null,
      status: 'CLOSED',
      closed_at: new Date('2026-07-14T20:00:00.000Z'),
      opening_float: 20000,
      cash_sales: 50000,
      movements: -5000,
      counted_cash: 64000,
      difference: -1000,
      ...overrides,
    });

    it('translates headers, status, forced flag and total', async () => {
      findCashSessions.mockResolvedValue([
        session('1', { forced: true }),
        session('2', {
          status: 'OPEN',
          closed_at: null,
          counted_cash: null,
          difference: null,
        }),
      ]);
      const service = new GetCashSessionsReportService(scopeService, {
        findCashSessions,
      } as unknown as DailyZPrismaRepository);
      const { none, es, en } = await variants((locale) =>
        service.executeCsv(authUser, 'branch-1', { locale }),
      );
      const esLines = linesOf(es);
      const enLines = linesOf(en);

      expect(es).toBe(none);
      expect(esLines[0]).toBe(BOM + CASH_SESSIONS_CSV_HEADERS.join(';'));
      expect(esLines[1]).toContain(';CERRADA;');
      expect(esLines[1]).toContain(';SI;');
      expect(esLines[2]).toContain(';ABIERTA;');
      expect(esLines[2]).toContain(';NO;');
      expect(enLines[0]).toBe(BOM + EN_CSV_HEADERS.cashSessions.join(';'));
      expect(enLines[1]).toContain(';CLOSED;');
      expect(enLines[1]).toContain(';YES;');
      expect(enLines[2]).toContain(';OPEN;');
      expect(enLines[2]).toContain(';NO;');
      expect(enLines[1].startsWith('Caja 1;Ana;')).toBe(true);
      expect(enLines[enLines.length - 1].startsWith('TOTAL;')).toBe(true);
    });
  });
});
