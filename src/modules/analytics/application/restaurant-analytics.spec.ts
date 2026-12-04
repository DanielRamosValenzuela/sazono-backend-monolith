import { Prisma } from '@prisma/client';
import { toBillFilter } from '../../reports/application/insights-shared';
import { previousScope } from '../../reports/application/get-summary-kpis.service';
import { EMPTY_FILTERS } from '../../reports/application/report-types';
import {
  CONSOLIDATED_CSV_HEADERS,
  branchScope,
  mapLimit,
  mergeDaily,
  mergeMethodRecords,
  parseBranchIds,
  pickHighlights,
  resolvePeriodKeys,
  splitAttention,
  sumKpiRecords,
  validateCustomRange,
} from './restaurant-analytics';

const branch = (hour: number) => ({
  id: 'b1',
  name: 'Alfa',
  clock: { timeZone: 'America/Santiago', businessDayStartHour: hour },
});

describe('resolvePeriodKeys', () => {
  it('resolves every period', () => {
    expect(resolvePeriodKeys('today', '2026-03-01')).toEqual({
      from: '2026-03-01',
      to: '2026-03-01',
    });
    expect(resolvePeriodKeys('yesterday', '2026-03-01')).toEqual({
      from: '2026-02-28',
      to: '2026-02-28',
    });
    expect(resolvePeriodKeys('last7', '2026-03-01')).toEqual({
      from: '2026-02-23',
      to: '2026-03-01',
    });
    expect(resolvePeriodKeys('last30', '2026-03-01')).toEqual({
      from: '2026-01-31',
      to: '2026-03-01',
    });
    expect(resolvePeriodKeys('thisMonth', '2026-03-01')).toEqual({
      from: '2026-03-01',
      to: '2026-03-01',
    });
    expect(resolvePeriodKeys('lastMonth', '2026-03-01')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('crosses the year and handles leap years', () => {
    expect(resolvePeriodKeys('lastMonth', '2026-01-01')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(resolvePeriodKeys('lastMonth', '2028-03-01')).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(resolvePeriodKeys('thisMonth', '2026-02-28')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });
});

describe('validateCustomRange', () => {
  it('accepts up to 92 days and rejects the rest', () => {
    expect(() => validateCustomRange('2026-01-01', '2026-04-02')).not.toThrow();
    expect(() => validateCustomRange('2026-01-01', '2026-04-03')).toThrow(
      'El rango no puede superar 92 días.',
    );
    expect(() => validateCustomRange('2026-02-30', '2026-03-01')).toThrow();
    expect(() => validateCustomRange('26-01-01', '2026-03-01')).toThrow();
    expect(() => validateCustomRange('2026-03-02', '2026-03-01')).toThrow(
      '"from" debe ser anterior o igual a "to".',
    );
  });
});

describe('branchScope', () => {
  it('uses the branch business day with an exclusive end', () => {
    const scope = branchScope(branch(4), '2026-12-01', '2026-12-03');

    expect(scope.start.toISOString()).toBe('2026-12-01T07:00:00.000Z');
    expect(scope.end.toISOString()).toBe('2026-12-04T07:00:00.000Z');
    expect(scope.cashierId).toBeNull();
    expect(scope.methods).toEqual([]);
    expect(scope.filters).toBe(EMPTY_FILTERS);
  });

  it('follows the start hour and the daylight saving change', () => {
    const zero = branchScope(branch(0), '2026-09-05', '2026-09-05');
    const four = branchScope(branch(4), '2026-09-05', '2026-09-05');

    expect(four.start.getTime() - zero.start.getTime()).toBe(4 * 3600_000);
    const april = branchScope(branch(4), '2026-04-04', '2026-04-05');

    expect(april.end.getTime() - april.start.getTime()).toBe(
      48 * 3600_000 + 3600_000,
    );
  });

  it('builds the previous window from the shared helpers', () => {
    const scope = branchScope(branch(4), '2026-12-05', '2026-12-07');
    const before = toBillFilter(previousScope(scope));

    expect(before.end).toEqual(scope.start);
    expect(before.start.getTime()).toBe(scope.start.getTime() - 3 * 86_400_000);
    expect(before.branchId).toBe('b1');
  });
});

describe('parseBranchIds', () => {
  it('lowercases, trims and deduplicates', () => {
    expect(parseBranchIds('AAA,aaa, bbb')).toEqual(['aaa', 'bbb']);
    expect(parseBranchIds(undefined)).toBeUndefined();
  });
});

describe('merge helpers', () => {
  it('sums kpi records with decimals as strings and numbers', () => {
    const total = sumKpiRecords([
      {
        bills: 1,
        table_bills: 1,
        guests: 2,
        gross: '100.5',
        tip: 1,
        refunded: 0,
      },
      {
        bills: 2,
        table_bills: 1,
        guests: 3,
        gross: 200,
        tip: '2',
        refunded: '5',
      },
    ]);

    expect(total.bills).toBe(3);
    expect(total.guests).toBe(5);
    expect(new Prisma.Decimal(total.gross).toString()).toBe('300.5');
    expect(new Prisma.Decimal(total.refunded).toString()).toBe('5');
  });

  it('merges method records by method', () => {
    const merged = mergeMethodRecords([
      [
        {
          method: 'CASH',
          payments: 1,
          bills: 1,
          amount: 10,
          tip: 0,
          refunded: 0,
        },
      ],
      [
        {
          method: 'CASH',
          payments: 2,
          bills: 1,
          amount: 5,
          tip: 1,
          refunded: 2,
        },
        {
          method: 'OTHER',
          payments: 1,
          bills: 1,
          amount: 1,
          tip: 0,
          refunded: 0,
        },
      ],
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ method: 'CASH', payments: 3, bills: 2 });
    expect(new Prisma.Decimal(merged[0].amount).toString()).toBe('15');
    expect(new Prisma.Decimal(merged[0].refunded).toString()).toBe('2');
  });

  it('fills missing days and sums distinct branches', () => {
    const daily = mergeDaily(
      [
        [
          {
            bucket: '2026-12-01',
            bills: 1,
            guests: 1,
            amount: 100,
            tip: 0,
            refunded: 10,
          },
        ],
        [
          {
            bucket: '2026-12-01',
            bills: 2,
            guests: 1,
            amount: 50,
            tip: 0,
            refunded: 0,
          },
          {
            bucket: '2026-12-03',
            bills: 1,
            guests: 1,
            amount: 20,
            tip: 0,
            refunded: 0,
          },
        ],
      ],
      '2026-12-01',
      '2026-12-04',
    );

    expect(daily).toEqual([
      { date: '2026-12-01', netSales: '140', bills: 3 },
      { date: '2026-12-02', netSales: '0', bills: 0 },
      { date: '2026-12-03', netSales: '20', bills: 1 },
      { date: '2026-12-04', netSales: '0', bills: 0 },
    ]);
  });

  it('picks highlights by name order on ties and hides trivial cases', () => {
    const d = (n: number) => new Prisma.Decimal(n);

    expect(pickHighlights([{ branchId: 'a', net: d(5) }])).toEqual({
      bestBranchId: null,
      worstBranchId: null,
    });
    expect(
      pickHighlights([
        { branchId: 'a', net: d(0) },
        { branchId: 'b', net: d(0) },
      ]),
    ).toEqual({ bestBranchId: null, worstBranchId: null });
    expect(
      pickHighlights([
        { branchId: 'a', net: d(10) },
        { branchId: 'b', net: d(10) },
        { branchId: 'c', net: d(0) },
        { branchId: 'd', net: d(0) },
      ]),
    ).toEqual({ bestBranchId: 'a', worstBranchId: 'c' });
  });

  it('splits the payment account alert out of the items', () => {
    expect(
      splitAttention([
        { kind: 'PAYMENT_ACCOUNT_ERROR', count: 2 },
        { kind: 'STALE_TABLES', count: 1 },
      ]),
    ).toEqual({
      items: [{ kind: 'STALE_TABLES', count: 1 }],
      paymentAccountErrors: 2,
    });
    expect(splitAttention([])).toEqual({ items: [], paymentAccountErrors: 0 });
  });

  it('has the same csv header keys in es and en', () => {
    expect(CONSOLIDATED_CSV_HEADERS.es.columns).toHaveLength(12);
    expect(CONSOLIDATED_CSV_HEADERS.en.columns).toHaveLength(12);
    expect(CONSOLIDATED_CSV_HEADERS.es.total).toBe('Total');
  });
});

describe('mapLimit', () => {
  it.each([1, 2])(
    'never exceeds the limit %d and keeps order',
    async (limit) => {
      let running = 0;
      let peak = 0;
      const result = await mapLimit([1, 2, 3, 4, 5], limit, async (n) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;

        return n * 2;
      });

      expect(result).toEqual([2, 4, 6, 8, 10]);
      expect(peak).toBe(limit);
    },
  );

  it('propagates the first error and starts no new tasks', async () => {
    const started: number[] = [];

    await expect(
      mapLimit([1, 2, 3, 4], 1, (n) => {
        started.push(n);

        if (n === 2) {
          return Promise.reject(new Error('boom'));
        }

        return Promise.resolve(n);
      }),
    ).rejects.toThrow('boom');
    expect(started).toEqual([1, 2]);
  });
});
