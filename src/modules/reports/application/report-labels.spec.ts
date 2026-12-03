import { LoginProfileType } from '../../auth/dto/login.dto';
import type { ReportsInsightsPrismaRepository } from '../infrastructure/reports-insights.prisma.repository';
import { GetOpenTabsService } from './get-open-tabs.service';
import { GetSalesByTimeService } from './get-sales-by-time.service';
import { GetTipsReportService } from './get-tips-report.service';
import { labelOf, TAB_STATUS_LABELS } from './report-labels';
import type { ReportScopeService } from './report-scope.service';
import { EMPTY_FILTERS, type ReportScope } from './report-types';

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

async function readLines(stream: AsyncIterable<unknown>): Promise<string[]> {
  const chunks: string[] = [];

  for await (const chunk of stream) {
    chunks.push(String(chunk));
  }

  return chunks.join('').split('\r\n');
}

describe('labelOf', () => {
  it('maps known keys, keeps unknown ones and drops empty values', () => {
    expect(labelOf(TAB_STATUS_LABELS, 'PARTIALLY_PAID')).toBe('Pago parcial');
    expect(labelOf(TAB_STATUS_LABELS, 'SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(labelOf(TAB_STATUS_LABELS, null)).toBeNull();
    expect(labelOf(TAB_STATUS_LABELS, '')).toBeNull();
  });
});

describe('Spanish CSV cells and file names', () => {
  const resolve = jest.fn();
  const resolveAccess = jest.fn();
  const repository = {
    findTipsByWaiterDay: jest.fn(),
    findTipPayouts: jest.fn(),
    findOpenTabs: jest.fn(),
    findHourWeekday: jest.fn(),
    findPeriodBuckets: jest.fn(),
  };
  const scopeService = {
    resolve,
    resolveAccess,
  } as unknown as ReportScopeService;
  const insights = repository as unknown as ReportsInsightsPrismaRepository;

  beforeEach(() => {
    jest.resetAllMocks();
    resolve.mockResolvedValue(scope);
  });

  it('prints the card tip payout status as a Spanish label with accented headers', async () => {
    repository.findTipsByWaiterDay.mockResolvedValue([
      {
        staff_id: 'w1',
        name: 'Ana',
        day: '2020-01-02',
        bills: 1,
        sales: '10000',
        tip: '1000',
        returned: '0',
      },
    ]);
    repository.findTipPayouts.mockResolvedValue([
      {
        staff_id: 'w1',
        paid_day: '2020-01-02',
        card_tip: '1000',
        card_tip_owed: '1000',
        cash_tip: '0',
        total_tip: '1000',
      },
    ]);

    const download = await new GetTipsReportService(
      scopeService,
      insights,
    ).executeCsv(authUser, 'branch-1', {});
    const lines = await readLines(download.stream);

    expect(lines[0]).toContain('Tarjeta más antigua;Vence;Días de antigüedad');
    expect(lines[1].endsWith(';Vencida')).toBe(true);
    expect(lines[1]).not.toMatch(/OVERDUE|NO_CARD_TIPS/);
  });

  it('prints open tab status, close reason and alert as Spanish and names the file in Spanish', async () => {
    resolve.mockResolvedValue(scope);
    repository.findOpenTabs.mockResolvedValue([
      {
        session_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
        bill_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
        ticket_number: 5,
        is_counter: false,
        customer_label: null,
        guest_count: 2,
        session_status: 'ABANDONED',
        bill_status: 'ABANDONED',
        table_name: 'M1',
        zone_name: null,
        waiter_name: 'Ana',
        opened_at: new Date('2026-07-14T16:00:00.000Z'),
        ended_at: new Date('2026-07-14T20:00:00.000Z'),
        close_reason: 'auto-expired',
        total: 5000,
        paid: 0,
        pending: 5000,
        cancelled_orders: null,
        cancelled_amount: null,
        total_count: 1,
        total_pending: 5000,
        total_alerts: 0,
      },
    ]);

    const download = await new GetOpenTabsService(
      scopeService,
      insights,
    ).executeCsv(authUser, 'branch-1', {
      kind: 'abandoned',
      from: '2026-07-14',
      to: '2026-07-15',
    });
    const lines = await readLines(download.stream);

    expect(download.filename).toBe('cuentas-abandonadas_branch-1.csv');
    expect(lines[0]).toContain('Pedidos anulados');
    expect(lines[1]).toContain(';Abandonada;');
    expect(lines[1]).toContain(';No;Cierre automático por inactividad;');
    expect(lines[1]).not.toMatch(/ABANDONED|auto-expired/);
  });

  it('accents the weekday labels and slugs the CSV file name in Spanish', async () => {
    repository.findHourWeekday.mockResolvedValue([]);

    const download = await new GetSalesByTimeService(
      scopeService,
      insights,
    ).executeCsv(authUser, 'branch-1', { bucket: 'weekday' });
    const lines = await readLines(download.stream);

    expect(download.filename).toBe(
      'ventas-por-dia-semana_branch-1_2026-07-14_2026-07-15.csv',
    );
    expect(
      lines.filter((line) => /^(Miércoles|Sábado);/.test(line)),
    ).toHaveLength(2);
  });
});
