import { BadRequestException } from '@nestjs/common';
import type { ReportsInsightsPrismaRepository } from '../../reports/infrastructure/reports-insights.prisma.repository';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { toBillFilter } from '../../reports/application/insights-shared';
import type { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import { GetRestaurantSummaryService } from './get-restaurant-summary.service';
import { branchScope } from './restaurant-analytics';
import type { RestaurantBranchScopeService } from './restaurant-branch-scope.service';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const tz = 'America/Santiago';
const branches = (hours = [4, 4, 4]) =>
  ['Alfa', 'Beta', 'Gamma'].slice(0, hours.length).map((name, i) => ({
    id: `b${i + 1}`,
    name,
    clock: { timeZone: tz, businessDayStartHour: hours[i] },
  }));
const kpi = (gross: number, bills: number, tableBills = bills) => ({
  bills,
  table_bills: tableBills,
  guests: bills * 2,
  gross,
  tip: 0,
  refunded: 0,
});

describe('GetRestaurantSummaryService', () => {
  const resolve = jest.fn();
  const tableCountsByBranch = jest.fn();
  const findKpiTotals = jest.fn();
  const findMethodBreakdown = jest.fn();
  const findPeriodBuckets = jest.fn();
  const service = new GetRestaurantSummaryService(
    { resolve } as unknown as RestaurantBranchScopeService,
    { tableCountsByBranch } as unknown as BranchAnalyticsPrismaRepository,
    {
      findKpiTotals,
      findMethodBreakdown,
      findPeriodBuckets,
    } as unknown as ReportsInsightsPrismaRepository,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-04T15:00:00Z'));
    resolve.mockResolvedValue({
      restaurantId: 'restaurant-1',
      coversAllBranches: true,
      branches: branches(),
    });
    tableCountsByBranch.mockResolvedValue(
      new Map([
        ['b1', { total: 10, occupied: 0 }],
        ['b2', { total: 5, occupied: 0 }],
        ['b3', { total: 0, occupied: 0 }],
      ]),
    );
    findKpiTotals.mockImplementation((filter: { branchId: string }) =>
      Promise.resolve(
        { b1: kpi(6000, 1), b2: kpi(3000, 2), b3: kpi(3000, 2) }[
          filter.branchId
        ],
      ),
    );
    findMethodBreakdown.mockImplementation(() =>
      Promise.resolve([
        {
          method: 'CASH',
          payments: 1,
          bills: 1,
          amount: 1000,
          tip: 0,
          refunded: 0,
        },
      ]),
    );
    findPeriodBuckets.mockImplementation(() =>
      Promise.resolve([
        {
          bucket: '2026-12-04',
          bills: 1,
          guests: 2,
          amount: 1000,
          tip: 0,
          refunded: 0,
        },
      ]),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs 3 statements per branch plus one table count', async () => {
    await service.execute(authUser, { period: 'today' });

    expect(findKpiTotals).toHaveBeenCalledTimes(3);
    expect(findMethodBreakdown).toHaveBeenCalledTimes(3);
    expect(findPeriodBuckets).toHaveBeenCalledTimes(3);
    expect(tableCountsByBranch).toHaveBeenCalledTimes(1);
  });

  it('adds one statement per branch with compare and builds previous', async () => {
    const result = await service.execute(authUser, {
      period: 'last7',
      compare: 'previous',
    });

    expect(findKpiTotals).toHaveBeenCalledTimes(6);
    expect(result.previousRange).toEqual({
      from: '2026-11-21',
      to: '2026-11-27',
    });
    expect(result.branches[0].previous).not.toBeNull();
    expect(result.totals.previous).not.toBeNull();
    expect(result.totals.delta?.netSales?.absolute).toBe('0');
  });

  it('uses the exact bill filter of each branch', async () => {
    await service.execute(authUser, { from: '2026-12-01', to: '2026-12-03' });

    const expected = toBillFilter(
      branchScope(branches()[1], '2026-12-01', '2026-12-03'),
    );

    expect(findKpiTotals).toHaveBeenCalledWith(expected);
    expect(findMethodBreakdown).toHaveBeenCalledWith(expected);
    expect(findPeriodBuckets).toHaveBeenCalledWith(expected, 'day');
  });

  it('sums rows into totals and shares add up to 100', async () => {
    const result = await service.execute(authUser, { period: 'last30' });

    expect(result.period).toBe('last30');
    expect(result.coversAllBranches).toBe(true);
    expect(result.timeZone).toBe(tz);
    expect(result.totals.current.netSales).toBe('12000');
    expect(result.totals.current.bills).toBe(5);
    expect(result.totals.current.averageTicket).toBe('2400');
    expect(
      result.branches.reduce((sum, row) => sum + row.shareOfNet, 0),
    ).toBeCloseTo(100, 1);
    expect(result.totals.methods[0]).toMatchObject({
      method: 'CASH',
      count: 3,
    });
    expect(result.totals.daily).toHaveLength(30);
    expect(result.totals.daily[29]).toEqual({
      date: '2026-12-04',
      netSales: '3000',
      bills: 3,
    });
    expect(result.highlights).toEqual({
      bestBranchId: 'b1',
      worstBranchId: 'b2',
    });
  });

  it('computes table turnover over table days', async () => {
    const result = await service.execute(authUser, {
      from: '2026-12-01',
      to: '2026-12-02',
    });

    expect(result.branches[0].current.tablesTurnover).toBe('0.05');
    expect(result.branches[2].current.tablesTurnover).toBeNull();
    expect(result.totals.current.tablesTurnover).toBe('0.17');
  });

  it('keeps shares at zero without net sales', async () => {
    findKpiTotals.mockResolvedValue(kpi(0, 0));
    const result = await service.execute(authUser, { period: 'today' });

    expect(result.branches.map((row) => row.shareOfNet)).toEqual([0, 0, 0]);
    expect(result.highlights.bestBranchId).toBeNull();
  });

  it('rejects invalid period and range combinations before resolving branches', async () => {
    const bad = [
      { period: 'today' as const, from: '2026-12-01', to: '2026-12-02' },
      { from: '2026-12-01' },
      { to: '2026-12-01' },
      { from: '2026-12-03', to: '2026-12-01' },
      { from: '2026-01-01', to: '2026-04-03' },
    ];

    for (const query of bad) {
      await expect(service.execute(authUser, query)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }

    await expect(
      service.execute(authUser, { from: '2026-01-01', to: '2026-04-02' }),
    ).resolves.toBeDefined();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('uses each branch business day and flags differing windows', async () => {
    jest.setSystemTime(new Date('2026-03-01T04:00:00Z'));
    resolve.mockResolvedValue({
      restaurantId: 'restaurant-1',
      coversAllBranches: false,
      branches: branches([4, 0]),
    });

    const result = await service.execute(authUser, { period: 'thisMonth' });

    expect(result.branches.map((row) => [row.from, row.to])).toEqual([
      ['2026-02-01', '2026-02-28'],
      ['2026-03-01', '2026-03-01'],
    ]);
    expect(result.windowsDiffer).toBe(true);
    expect(result.from).toBe('2026-02-01');
    expect(result.to).toBe('2026-03-01');
  });

  it('is all or nothing when one branch query fails', async () => {
    findPeriodBuckets.mockRejectedValue(new Error('db down'));

    await expect(
      service.execute(authUser, { period: 'today' }),
    ).rejects.toThrow('db down');
  });

  it('never queries more than two branches at once', async () => {
    let running = 0;
    let peak = 0;

    findKpiTotals.mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running -= 1;

      return kpi(1, 1);
    });
    await service.execute(authUser, { period: 'today' });

    expect(peak).toBeLessThanOrEqual(2);
  });

  describe('csv', () => {
    const read = async (query: Parameters<typeof service.executeCsv>[1]) => {
      const download = await service.executeCsv(authUser, query);
      let text = '';

      for await (const chunk of download.stream) {
        text += String(chunk);
      }

      return { filename: download.filename, text };
    };

    it('has one row per branch plus a total, in Spanish by default', async () => {
      const { filename, text } = await read({
        from: '2026-12-01',
        to: '2026-12-02',
      });
      const lines = text.trim().split('\r\n');

      expect(filename).toBe('consolidado_2026-12-01_2026-12-02.csv');
      expect(text.startsWith('\uFEFFSucursal;Desde;Hasta;Venta bruta')).toBe(
        true,
      );
      expect(lines).toHaveLength(5);
      expect(lines[1]).toBe(
        'Alfa;2026-12-01;2026-12-02;6000;0;6000;0;1;6000;2;0,05;50',
      );
      expect(lines[4]).toBe(
        'Total;2026-12-01;2026-12-02;12000;0;12000;0;5;2400;10;0,17;100',
      );
    });

    it('uses English headers and the same rows, and ignores compare', async () => {
      const es = await read({ from: '2026-12-01', to: '2026-12-02' });

      findKpiTotals.mockClear();

      const en = await read({
        from: '2026-12-01',
        to: '2026-12-02',
        locale: 'en',
        compare: 'previous',
      });

      expect(en.text.startsWith('\uFEFFBranch;From;To;Gross sales')).toBe(true);
      expect(en.text.split('\r\n').slice(1)).toEqual(
        es.text.split('\r\n').slice(1),
      );
      expect(findKpiTotals).toHaveBeenCalledTimes(3);
    });

    it('sanitizes branch names that look like formulas', async () => {
      resolve.mockResolvedValue({
        restaurantId: 'restaurant-1',
        coversAllBranches: true,
        branches: [
          {
            id: 'b1',
            name: '=cmd',
            clock: { timeZone: tz, businessDayStartHour: 4 },
          },
        ],
      });

      const { text } = await read({ period: 'today' });

      expect(text.split('\r\n')[1].startsWith("'=cmd;")).toBe(true);
    });
  });
});
