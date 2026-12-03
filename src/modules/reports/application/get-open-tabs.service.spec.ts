import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  OpenTabWindowRecord,
  ReportsInsightsPrismaRepository,
} from '../infrastructure/reports-insights.prisma.repository';
import {
  GetOpenTabsService,
  MAX_OPEN_TAB_CSV_ROWS,
  MAX_OPEN_TAB_ROWS,
  OPEN_TABS_CSV_HEADERS,
  OPEN_TABS_TRUNCATED_ROW,
} from './get-open-tabs.service';
import { EMPTY_FILTERS, type ReportScope } from './report-types';
import type { ReportScopeService } from './report-scope.service';

const authUser = { sub: 'auth-1' } as JwtPayload;

function record(
  index: number,
  window: { count: number; pending: string; alerts: number },
): OpenTabWindowRecord {
  return {
    session_id: `session-${index}`,
    bill_id: `bill-${index}`,
    ticket_number: index,
    is_counter: false,
    customer_label: null,
    guest_count: 2,
    session_status: 'ABANDONED',
    bill_status: 'OPEN',
    table_name: 'M1',
    zone_name: null,
    waiter_name: 'Ana',
    opened_at: new Date('2026-11-30T20:00:00.000Z'),
    ended_at: new Date('2026-12-01T01:00:00.000Z'),
    close_reason: null,
    total: '1000',
    paid: '0',
    pending: '1000',
    discount: '0',
    cancelled_orders: null,
    cancelled_amount: null,
    total_count: window.count,
    total_pending: window.pending,
    total_alerts: window.alerts,
  };
}

async function collect(stream: AsyncIterable<unknown>): Promise<string> {
  let text = '';

  for await (const chunk of stream) {
    text += String(chunk);
  }

  return text;
}

describe('GetOpenTabsService', () => {
  const findOpenTabsMock = jest.fn();
  const resolveMock = jest.fn();
  const resolveAccessMock = jest.fn();
  const service = new GetOpenTabsService(
    {
      resolve: resolveMock,
      resolveAccess: resolveAccessMock,
    } as unknown as ReportScopeService,
    {
      findOpenTabs: findOpenTabsMock,
    } as unknown as ReportsInsightsPrismaRepository,
  );
  const scope: ReportScope = {
    branchId: 'branch-1',
    timeZone: 'America/Santiago',
    businessDayStartHour: 0,
    from: '2026-09-01',
    to: '2026-12-01',
    start: new Date('2026-09-01T04:00:00.000Z'),
    end: new Date('2026-12-02T03:00:00.000Z'),
    cashierId: null,
    methods: [],
    cashierScoped: false,
    filters: EMPTY_FILTERS,
  };
  const access = (cashierScoped: boolean) => ({
    timeZone: 'America/Santiago',
    businessDayStartHour: 0,
    cashierScoped,
    staffUserId: 'staff-1',
    todayStart: scope.start,
    todayEnd: scope.end,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    resolveMock.mockResolvedValue(scope);
    resolveAccessMock.mockResolvedValue(access(false));
  });

  it('takes the totals from the window columns of the whole filter, not from the truncated rows', async () => {
    const rows = Array.from({ length: MAX_OPEN_TAB_ROWS + 1 }, (_, index) =>
      record(index, { count: 800, pending: '800000', alerts: 0 }),
    );
    findOpenTabsMock.mockResolvedValue(rows);

    const response = await service.execute(authUser, 'branch-1', {
      kind: 'abandoned',
    });

    expect(response.truncated).toBe(true);
    expect(response.rows).toHaveLength(MAX_OPEN_TAB_ROWS);
    expect(response.totals).toEqual({
      count: 800,
      pending: '800000',
      alerts: 0,
    });
    expect(findOpenTabsMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: MAX_OPEN_TAB_ROWS + 1 }),
    );
  });

  it('keeps the totals of an untruncated answer and returns zeros for no rows', async () => {
    findOpenTabsMock.mockResolvedValueOnce([
      record(1, { count: 2, pending: '2000', alerts: 0 }),
      record(2, { count: 2, pending: '2000', alerts: 0 }),
    ]);

    const response = await service.execute(authUser, 'branch-1', {
      kind: 'abandoned',
    });

    expect(response.truncated).toBe(false);
    expect(response.totals).toEqual({ count: 2, pending: '2000', alerts: 0 });

    findOpenTabsMock.mockResolvedValueOnce([]);
    const empty = await service.execute(authUser, 'branch-1', {
      kind: 'abandoned',
    });

    expect(empty.totals).toEqual({ count: 0, pending: '0', alerts: 0 });
    expect(empty.rows).toEqual([]);
  });

  it('passes the clock and the alert threshold to the open tabs query and reports its alert total', async () => {
    findOpenTabsMock.mockResolvedValue([
      record(1, { count: 3, pending: '3000', alerts: 2 }),
    ]);

    const response = await service.execute(authUser, 'branch-1', {
      kind: 'open',
    });

    expect(findOpenTabsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'open',
        alertAfterMinutes: 180,
        now: expect.any(Date) as Date,
      }),
    );
    expect(response.totals).toEqual({ count: 3, pending: '3000', alerts: 2 });
  });

  it('refuses the open tabs to a cashier', async () => {
    resolveAccessMock.mockResolvedValue(access(true));

    await expect(
      service.execute(authUser, 'branch-1', { kind: 'open' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('exports up to the larger csv limit and marks a truncated export with a last row', async () => {
    const rows = Array.from({ length: MAX_OPEN_TAB_CSV_ROWS + 1 }, (_, index) =>
      record(index, { count: 12000, pending: '1', alerts: 0 }),
    );
    findOpenTabsMock.mockResolvedValue(rows);

    const csv = await service.executeCsv(authUser, 'branch-1', {
      kind: 'abandoned',
    });
    const text = await collect(csv.stream);
    const lines = text.trim().split(/\r?\n/);

    expect(findOpenTabsMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: MAX_OPEN_TAB_CSV_ROWS + 1 }),
    );
    expect(lines).toHaveLength(MAX_OPEN_TAB_CSV_ROWS + 2);
    expect(lines[lines.length - 1]).toContain(OPEN_TABS_TRUNCATED_ROW);
    expect(lines[lines.length - 1].split(';')).toHaveLength(
      OPEN_TABS_CSV_HEADERS.length,
    );
  });

  it('does not add the marker row when the export fits', async () => {
    findOpenTabsMock.mockResolvedValue([
      record(1, { count: 1, pending: '1000', alerts: 0 }),
    ]);

    const csv = await service.executeCsv(authUser, 'branch-1', {
      kind: 'abandoned',
    });
    const text = await collect(csv.stream);

    expect(text).not.toContain(OPEN_TABS_TRUNCATED_ROW);
  });
});
