import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { EMPTY_FILTERS } from '../application/report-types';
import { ReportsInsightsPrismaRepository } from './reports-insights.prisma.repository';
import { WAITER_ID_SQL } from './report-sql';

describe('ReportsInsightsPrismaRepository', () => {
  const queryRawMock = jest.fn();
  const repository = new ReportsInsightsPrismaRepository({
    $queryRaw: queryRawMock,
  } as unknown as PrismaService);
  const branchId = '11111111-1111-4111-8111-111111111111';
  const now = new Date('2026-12-01T20:00:00.000Z');
  const filter = {
    ...EMPTY_FILTERS,
    branchId,
    start: new Date('2026-07-14T04:00:00.000Z'),
    end: new Date('2026-07-16T04:00:00.000Z'),
    timeZone: 'America/Santiago',
    cashierId: null,
    methods: [],
  };

  async function last(run: () => Promise<unknown>): Promise<Prisma.Sql> {
    queryRawMock.mockResolvedValue([{}]);
    await run();

    return queryRawMock.mock.calls[
      queryRawMock.mock.calls.length - 1
    ][0] as Prisma.Sql;
  }

  beforeEach(() => {
    queryRawMock.mockReset();
  });

  it('builds the method breakdown over the eligible bills and subtracts the refunds of the period', async () => {
    const query = await last(() => repository.findMethodBreakdown(filter));
    const flat = query.sql.replace(/\s+/g, ' ');

    expect(query.sql).toContain('SUM(p.amount - p.tip_amount)');
    expect(flat).toContain('FROM refunds r');
    expect(flat).toContain("r.status = 'SUCCEEDED'");
    expect(flat).toContain('r.completed_at >=');
    expect(flat).toContain('UNION ALL');
    expect(query.sql).toContain("p.status = 'PAID'");
    expect(query.sql).toContain('GROUP BY 1');
    expect(query.values).toEqual(
      expect.arrayContaining([branchId, filter.start, filter.end]),
    );
  });

  it.each([
    ['method', () => repository.findMethodBreakdown(filter)],
    ['waiter', () => repository.findWaiterBreakdown(filter)],
    ['cashier', () => repository.findCashierBreakdown(filter)],
  ])(
    'drops the zero consumption refund rows of tip-only refunds in the %s breakdown',
    async (_name, run) => {
      const query = await last(run);

      expect(query.sql.replace(/\s+/g, ' ')).toContain(
        ') x WHERE x.consumption <> 0 GROUP BY',
      );
    },
  );

  it('attributes the waiter with the three fallbacks in order', async () => {
    const query = await last(() => repository.findWaiterBreakdown(filter));
    const flat = query.sql.replace(/\s+/g, ' ');

    const waiter = WAITER_ID_SQL.sql.replace(/\s+/g, ' ');

    expect(flat).toContain(`${waiter} AS waiter_id`);
    expect(waiter).toContain(
      'COALESCE(ts.assigned_staff_user_id, ts.opened_by_staff_user_id, ( SELECT wo.created_by_staff_user_id FROM orders wo WHERE wo.bill_id = b.id AND wo.created_by_staff_user_id IS NOT NULL ORDER BY wo.created_at ASC, wo.id ASC LIMIT 1 ))',
    );
  });

  it('counts a bill once per cashier and separates the online payments', async () => {
    const query = await last(() => repository.findCashierBreakdown(filter));
    const flat = query.sql.replace(/\s+/g, ' ');

    expect(flat).toContain(
      'GROUP BY e.id, e.bill_status, e.guest_count, p.staff_user_id',
    );
    expect(flat).toContain("p.source = 'WEB_QR'");
  });

  it.each([
    ['method', () => repository.findMethodBreakdown(filter)],
    ['waiter', () => repository.findWaiterBreakdown(filter)],
    ['cashier', () => repository.findCashierBreakdown(filter)],
    ['hour', () => repository.findHourWeekday(filter)],
    ['day', () => repository.findPeriodBuckets(filter, 'day')],
    ['tips', () => repository.findTipsByWaiterDay(filter)],
    ['kpi', () => repository.findKpiTotals(filter)],
  ])(
    'counts only closed bills in the %s report while the collected money keeps every bill',
    async (_name, run) => {
      const query = await last(run);
      const flat = query.sql.replace(/\s+/g, ' ');

      expect(flat).toMatch(
        /COUNT\((DISTINCT )?(e\.id|\*)\) FILTER \(WHERE [a-z]+\.bill_status = 'PAID'/,
      );
      expect(flat).not.toMatch(/SUM\([a-z]+\.(total|amount|tip)\) FILTER/);
    },
  );

  it('buckets in the restaurant timezone with ISO weekdays and never inlines the zone', async () => {
    const heat = await last(() => repository.findHourWeekday(filter));
    const days = await last(() => repository.findPeriodBuckets(filter, 'day'));
    const months = await last(() =>
      repository.findPeriodBuckets(filter, 'month'),
    );

    expect(heat.sql).toContain('EXTRACT(ISODOW FROM x.business_at)');
    expect(heat.sql).toContain('EXTRACT(HOUR FROM x.local_at)');
    expect(heat.sql).toContain('AT TIME ZONE');
    expect(heat.sql).not.toContain('America/Santiago');
    expect(heat.sql).not.toContain('make_interval');
    expect(heat.values).toContain('America/Santiago');
    expect(days.values).toContain('YYYY-MM-DD');
    expect(months.values).toContain('YYYY-MM');
  });

  describe('business day', () => {
    const shifted = { ...filter, businessDayStartHour: 4 };
    const shift = 'make_interval(hours => ?::int)';

    it('shifts the weekday of the heatmap but not the clock hour', async () => {
      const heat = await last(() => repository.findHourWeekday(shifted));
      const flat = heat.sql.replace(/\s+/g, ' ');

      expect(flat).toContain('EXTRACT(ISODOW FROM x.business_at)');
      expect(flat).toContain('EXTRACT(HOUR FROM x.local_at)');
      expect(flat).toContain(shift);
      expect(heat.values).toContain(4);
    });

    it.each([
      ['day', 'YYYY-MM-DD'],
      ['month', 'YYYY-MM'],
    ] as const)(
      'buckets the %s by the business day',
      async (bucket, format) => {
        const query = await last(() =>
          repository.findPeriodBuckets(shifted, bucket),
        );
        const flat = query.sql.replace(/\s+/g, ' ');

        expect(flat).toContain(`to_char((`);
        expect(flat).toContain(shift);
        expect(query.values).toContain(format);
      },
    );

    it('shifts the tip days and the payout days', async () => {
      const tips = await last(() => repository.findTipsByWaiterDay(shifted));
      const payouts = await last(() => repository.findTipPayouts(shifted));

      expect(tips.sql.replace(/\s+/g, ' ')).toContain(shift);
      expect(payouts.sql.replace(/\s+/g, ' ')).toContain(shift);
    });

    it('leaves the day buckets untouched when the hour is 0', async () => {
      const query = await last(() =>
        repository.findPeriodBuckets(filter, 'day'),
      );

      expect(query.sql).not.toContain('make_interval');
    });
  });

  it('computes tip payouts per paid day for card methods passed as parameters', async () => {
    const query = await last(() => repository.findTipPayouts(filter));

    expect(query.sql).toContain('p.tip_amount > 0');
    expect(query.sql).toContain('FILTER (WHERE p.method::text IN');
    expect(query.sql).toContain('p.tip_amount - p.refunded_tip_amount');
    expect(query.values).toEqual(
      expect.arrayContaining([
        'CREDIT_CARD',
        'DEBIT_CARD',
        'MERCADO_PAGO',
        'MACH',
      ]),
    );
  });

  it.each([
    ['open', "ts.status::text = 'OPEN'", 'ORDER BY ts.opened_at ASC'],
    [
      'abandoned',
      "ts.status::text = 'ABANDONED'",
      'ORDER BY ts.closed_at DESC',
    ],
    ['cancelled', "o.status::text = 'CANCELLED'", 'ORDER BY cx.last_at DESC'],
  ] as const)(
    'filters the %s tabs by kind with parameterised limits',
    async (kind, condition, order) => {
      const query = await last(() =>
        repository.findOpenTabs({
          kind,
          branchId,
          start: filter.start,
          end: filter.end,
          waiterId: branchId,
          tableId: null,
          zoneId: null,
          limit: 501,
          now,
          alertAfterMinutes: 180,
        }),
      );
      const flat = query.sql.replace(/\s+/g, ' ');

      expect(flat).toContain(condition);
      expect(flat).toContain(order);
      expect(flat).toContain(
        `${WAITER_ID_SQL.sql.replace(/\s+/g, ' ')} = ?::uuid`,
      );
      expect(flat).toContain(
        `LEFT JOIN staff_users wu ON wu.id = ${WAITER_ID_SQL.sql.replace(/\s+/g, ' ')}`,
      );
      expect(query.values).toEqual(expect.arrayContaining([branchId, 501]));
    },
  );

  it.each(['open', 'abandoned', 'cancelled'] as const)(
    'reads the totals of the whole %s filter in the same statement before the limit',
    async (kind) => {
      const query = await last(() =>
        repository.findOpenTabs({
          kind,
          branchId,
          start: filter.start,
          end: filter.end,
          waiterId: null,
          tableId: null,
          zoneId: null,
          limit: 501,
          now,
          alertAfterMinutes: 180,
        }),
      );
      const flat = query.sql.replace(/\s+/g, ' ');

      expect(flat).toContain('(COUNT(*) OVER ())::int AS total_count');
      expect(flat).toContain(
        'COALESCE(SUM(COALESCE(b.remaining_amount, 0)) OVER (), 0) AS total_pending',
      );

      if (kind === 'open') {
        expect(flat).toContain(
          '(COUNT(*) FILTER (WHERE ts.opened_at <= ?::timestamptz - make_interval(mins => ?::int)) OVER ())::int AS total_alerts',
        );
        expect(query.values).toContain(181);
        expect(query.values).toContain(now);
      } else {
        expect(flat).toContain('0::int AS total_alerts');
        expect(flat).not.toContain('make_interval');
      }
    },
  );

  it('returns the single kpi row and the physical table count', async () => {
    queryRawMock.mockResolvedValueOnce([{ bills: 3 }]);
    await expect(repository.findKpiTotals(filter)).resolves.toEqual({
      bills: 3,
    });

    queryRawMock.mockResolvedValueOnce([{ total: 7 }]);
    await expect(repository.countPhysicalTables(branchId)).resolves.toBe(7);
    queryRawMock.mockResolvedValueOnce([]);
    await expect(repository.countPhysicalTables(branchId)).resolves.toBe(0);
  });
});
