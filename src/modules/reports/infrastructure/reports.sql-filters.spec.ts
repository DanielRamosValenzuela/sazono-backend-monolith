import type { Prisma } from '@prisma/client';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { EMPTY_FILTERS } from '../application/report-types';
import { ReportsPrismaRepository } from './reports.prisma.repository';
import { WAITER_ID_SQL } from './report-sql';

describe('ReportsPrismaRepository filters', () => {
  const queryRawMock = jest.fn();
  const repository = new ReportsPrismaRepository(
    {
      $queryRaw: queryRawMock,
    } as unknown as PrismaService,
    {} as unknown as BranchTimezoneService,
  );
  const branchId = '11111111-1111-4111-8111-111111111111';
  const uuid = '22222222-2222-4222-8222-222222222222';
  const base = {
    ...EMPTY_FILTERS,
    branchId,
    start: new Date('2026-07-14T04:00:00.000Z'),
    end: new Date('2026-07-16T04:00:00.000Z'),
    timeZone: 'America/Santiago',
    cashierId: null,
    methods: [],
  };
  const billFilter = {
    ...base,
    orderBy: 'closedAt' as const,
    direction: 'desc' as const,
  };
  const paymentsFilter = {
    ...base,
    kind: 'all' as const,
    provider: null,
    status: null,
    orderBy: 'eventAt' as const,
    direction: 'desc' as const,
  };

  async function last(run: () => Promise<unknown>): Promise<Prisma.Sql> {
    queryRawMock.mockResolvedValue([]);
    await run();

    return queryRawMock.mock.calls[
      queryRawMock.mock.calls.length - 1
    ][0] as Prisma.Sql;
  }

  beforeEach(() => {
    queryRawMock.mockReset();
  });

  describe('closed versus partially collected bills', () => {
    it('exposes the bill status in the eligible bills and in the page rows', async () => {
      const query = await last(() =>
        repository.findBillPage(billFilter, null, 51),
      );
      const flat = query.sql.replace(/\s+/g, ' ');

      expect(flat).toContain('b.status::text AS bill_status');
      expect(flat).toContain('pg.bill_status');
    });

    it('counts only PAID bills as bills and sums the rest as partial collections without changing the money', async () => {
      const query = await last(() => repository.findMethodTotals(billFilter));
      const flat = query.sql.replace(/\s+/g, ' ');

      expect(flat).toContain(
        "COUNT(*) FILTER (WHERE bill_status = 'PAID')::int AS bills",
      );
      expect(flat).toContain(
        "COUNT(*) FILTER (WHERE bill_status <> 'PAID')::int AS partial_bills",
      );
      expect(flat).toContain("SUM(total) FILTER (WHERE bill_status <> 'PAID')");
      expect(flat).toContain(
        'COALESCE(SUM(p.amount - p.tip_amount), 0) AS consumption',
      );
    });
  });

  describe('waiter attribution', () => {
    it('joins the waiter name through the assigned, opener and first order creator fallback in every listing', async () => {
      const join = `LEFT JOIN staff_users wu ON wu.id = ${WAITER_ID_SQL.sql}`;
      const page = await last(() =>
        repository.findBillPage(billFilter, null, 10),
      );
      const payments = await last(() =>
        repository.findPaymentsPage(paymentsFilter, null, 10),
      );
      queryRawMock.mockClear();
      await last(() => repository.findOrderDetail(branchId, uuid));
      const detail = queryRawMock.mock.calls[0][0] as Prisma.Sql;

      expect(WAITER_ID_SQL.sql).toContain(
        'COALESCE(ts.assigned_staff_user_id, ts.opened_by_staff_user_id, (',
      );
      expect(page.sql).toContain(join);
      expect(payments.sql).toContain(join);
      expect(detail.sql).toContain(join);
    });
  });

  describe('findBillPage', () => {
    it('orders by closing time descending with a bill id tie-break and no cursor by default', async () => {
      const query = await last(() =>
        repository.findBillPage(billFilter, null, 51),
      );

      expect(query.sql).toContain('ORDER BY e.closed_at DESC, e.id DESC');
      expect(query.sql).toContain('ORDER BY pg.closed_at DESC, pg.id DESC');
      expect(query.sql).not.toContain('WHERE (e.');
      expect(query.values).toContain(51);
    });

    it.each([
      ['closedAt', 'closed_at', '::timestamptz', '2026-07-15T20:00:00.000Z'],
      ['total', 'total', '::numeric', '10000.00'],
      ['tip', 'tip', '::numeric', '1000.00'],
      ['orderNumber', 'order_key', '::text COLLATE "C"', '000201'],
    ] as const)(
      'builds a stable keyset for %s ascending and descending',
      async (orderBy, column, cast, value) => {
        const asc = await last(() =>
          repository.findBillPage(
            { ...billFilter, orderBy, direction: 'asc' },
            { value, id: uuid },
            10,
          ),
        );
        const desc = await last(() =>
          repository.findBillPage(
            { ...billFilter, orderBy, direction: 'desc' },
            { value, id: uuid },
            10,
          ),
        );

        expect(asc.sql).toContain(
          `WHERE (e.${column} > ?${cast} OR (e.${column} = ?${cast} AND e.id > ?::uuid))`,
        );
        expect(asc.sql).toContain(`ORDER BY e.${column} ASC, e.id ASC`);
        expect(desc.sql).toContain(
          `WHERE (e.${column} < ?${cast} OR (e.${column} = ?${cast} AND e.id < ?::uuid))`,
        );
        expect(desc.sql).toContain(`ORDER BY e.${column} DESC, e.id DESC`);
        expect(asc.values).toEqual(
          expect.arrayContaining([value, uuid, branchId]),
        );
        expect(asc.sql).not.toContain(value);
      },
    );

    it('embeds the payments of the page bills so no second round trip is needed', async () => {
      const query = await last(() =>
        repository.findBillPage(billFilter, null, 10),
      );

      expect(query.sql).toContain('json_agg');
      expect(query.sql).toContain('LEFT JOIN LATERAL');
      expect(query.sql).toContain('WHERE p.bill_id = pg.id');
    });

    it('applies the bill level filters with bound parameters only', async () => {
      const query = await last(() =>
        repository.findBillPage(
          {
            ...billFilter,
            waiterId: uuid,
            tableId: uuid,
            zoneId: uuid,
            billStatuses: ['MIXED'],
            minAmount: 1000,
            maxAmount: 9000,
            hasTip: true,
            minTip: 200,
            sources: ['WEB_QR'],
            cashierId: uuid,
            methods: ['CASH', 'SIN_CLASIFICAR'],
          },
          null,
          10,
        ),
      );

      expect(query.sql).toContain(`${WAITER_ID_SQL.sql} = ?::uuid`);
      expect(query.sql).toContain('t.id = ?::uuid');
      expect(query.sql).toContain('t.zone_id = ?::uuid');
      expect(query.sql).toContain('agg.method_count > 1');
      expect(query.sql).toContain('agg.total >= ?::numeric');
      expect(query.sql).toContain('agg.total <= ?::numeric');
      expect(query.sql).toContain('agg.tip > 0');
      expect(query.sql).toContain('agg.tip >= ?::numeric');
      expect(query.sql).toContain('p.source IN (?)');
      expect(query.sql).toContain('p.staff_user_id = ?::uuid');
      expect(query.sql).toContain('p.method IS NULL');
      expect(query.values).toEqual(
        expect.arrayContaining([uuid, 1000, 9000, 200, 'WEB_QR', 'CASH']),
      );
      expect(query.sql).not.toContain(uuid);
    });

    it('maps PAID_FULL to a single method and both statuses to no restriction', async () => {
      const full = await last(() =>
        repository.findBillPage(
          { ...billFilter, billStatuses: ['PAID_FULL'] },
          null,
          10,
        ),
      );
      const both = await last(() =>
        repository.findBillPage(
          { ...billFilter, billStatuses: ['PAID_FULL', 'MIXED'] },
          null,
          10,
        ),
      );

      expect(full.sql).toContain('agg.method_count <= 1');
      expect(both.sql).not.toContain('agg.method_count <=');
      expect(both.sql).not.toContain('agg.method_count >');
    });

    it('searches case-insensitively with an explicit escape character and a pre-escaped bound pattern', async () => {
      const query = await last(() =>
        repository.findBillPage({ ...billFilter, q: '50%_off!' }, null, 10),
      );

      expect(query.sql).toContain("ILIKE ? ESCAPE '!'");
      expect(query.sql).toContain('ts.customer_label');
      expect(query.sql).toContain('t.name');
      expect(query.sql).toContain('CONCAT(wu.first_name');
      expect(query.sql).toContain('CONCAT(qs.first_name');
      expect(query.values).toContain('%50!%!_off!!%');
      expect(query.sql).not.toContain('50');
    });

    it('never lets injection-like search text reach the SQL string', async () => {
      const hostile = "'; DROP TABLE bills; --";
      const query = await last(() =>
        repository.findBillPage(
          {
            ...billFilter,
            q: hostile,
            productName: hostile,
            categoryPath: [hostile, 'b'],
          },
          null,
          10,
        ),
      );

      expect(query.sql).not.toContain('DROP');
      expect(query.sql).not.toContain(hostile);
      expect(query.values).toEqual(
        expect.arrayContaining([`%${hostile}%`, hostile]),
      );
    });

    it('filters the local time of day with a single range and across midnight', async () => {
      const day = await last(() =>
        repository.findBillPage(
          { ...billFilter, timeFromMinute: 720, timeToMinute: 900 },
          null,
          10,
        ),
      );
      const night = await last(() =>
        repository.findBillPage(
          { ...billFilter, timeFromMinute: 1320, timeToMinute: 120 },
          null,
          10,
        ),
      );
      const onlyFrom = await last(() =>
        repository.findBillPage(
          { ...billFilter, timeFromMinute: 600 },
          null,
          10,
        ),
      );

      expect(day.sql).toContain('AT TIME ZONE ?::text');
      expect(day.sql).toContain('>= ?::int');
      expect(day.sql).toContain('<= ?::int');
      expect(day.sql).not.toContain('>= ?::int OR');
      expect(night.sql).toContain('>= ?::int OR');
      expect(night.values).toEqual(expect.arrayContaining([1320, 120]));
      expect(onlyFrom.sql).toContain('>= ?::int');
      expect(onlyFrom.sql).not.toContain('<= ?::int');
      expect(day.values).toContain('America/Santiago');
    });

    it('filters ISO weekdays in the restaurant timezone', async () => {
      const query = await last(() =>
        repository.findBillPage(
          { ...billFilter, weekdays: [1, 6, 7] },
          null,
          10,
        ),
      );

      expect(query.sql).toContain('EXTRACT(ISODOW FROM');
      expect(query.sql).toContain('::int IN (?,?,?)');
      expect(query.values).toEqual(expect.arrayContaining([1, 6, 7]));
    });

    it('matches bills containing sold items by product id, product name and category prefix', async () => {
      const query = await last(() =>
        repository.findBillPage(
          {
            ...billFilter,
            productId: uuid,
            productName: 'Cafe Latte',
            categoryPath: ['Cafe', 'Bebidas Calientes'],
          },
          null,
          10,
        ),
      );

      expect(query.sql).toContain('EXISTS (');
      expect(query.sql).toContain('oi.menu_item_id = ?::uuid');
      expect(query.sql).toContain('LOWER(oi.name_snapshot) = LOWER(?::text)');
      expect(query.sql).toContain('cardinality(ARRAY[?,?]::text[])');
      expect(query.sql).toContain("oi.status::text <> 'CANCELLED'");
      expect(query.values).toEqual(
        expect.arrayContaining([
          uuid,
          'Cafe Latte',
          'Cafe',
          'Bebidas Calientes',
          '(Sin categoria)',
          'CONFIRMED',
        ]),
      );
    });

    it('adds no extra conditions for an empty filter set', async () => {
      const query = await last(() =>
        repository.findBillPage(billFilter, null, 10),
      );

      expect(query.sql).not.toContain('ILIKE');
      expect(query.sql).not.toContain('AT TIME ZONE');
      expect(query.sql).not.toContain('agg.method_count >');
      expect(query.sql).not.toContain('agg.method_count <=');
      expect(query.sql).not.toContain('menu_item_id');
    });
  });

  describe('findMethodTotals', () => {
    it('reuses the exact eligible bill set for the totals and counts the bills in the same statement', async () => {
      const filter = { ...billFilter, waiterId: uuid, q: 'ana' };
      const page = await last(() => repository.findBillPage(filter, null, 10));
      const totals = await last(() => repository.findMethodTotals(filter));

      expect(totals.sql).toContain('WITH e AS (');
      expect(totals.sql).toContain('bill_count');
      expect(totals.sql).toContain('(SELECT bills FROM bill_count) AS bills');
      expect(totals.sql).toContain(`${WAITER_ID_SQL.sql} = ?::uuid`);
      expect(totals.sql).toContain("ILIKE ? ESCAPE '!'");
      expect(totals.values).toEqual(
        expect.arrayContaining([uuid, '%ana%', branchId]),
      );
      expect(page.values).toEqual(
        expect.arrayContaining([uuid, '%ana%', branchId]),
      );
    });
  });

  describe('hierarchy queries', () => {
    const hierarchyFilter = {
      ...base,
      waiterId: uuid,
      zoneId: uuid,
      weekdays: [6, 7],
      sources: ['CASHIER' as const],
      cashierId: uuid,
      methods: ['CASH' as const],
      includeModifiers: true,
    };

    it.each([
      ['findCollectedBillLines'],
      ['findCancelledQuantityLines'],
      ['findCollectedTotal'],
    ] as const)(
      '%s applies the bill level filters to the eligible bills',
      async (method) => {
        const query = await last(() => repository[method](hierarchyFilter));

        expect(query.sql).toContain(`${WAITER_ID_SQL.sql} = ?::uuid`);
        expect(query.sql).toContain('t.zone_id = ?::uuid');
        expect(query.sql).toContain('EXTRACT(ISODOW FROM');
        expect(query.sql).toContain('p.source IN (?)');
        expect(query.sql).toContain('p.staff_user_id = ?::uuid');
      },
    );
  });

  describe('findPaymentsPage', () => {
    it.each([
      ['eventAt', 'event_at', '::timestamptz', '2026-07-15T20:00:00.000Z'],
      ['amount', 'amount', '::numeric', '5000.00'],
      ['tip', 'tip', '::numeric', '0.00'],
    ] as const)(
      'builds a stable keyset for %s in both directions',
      async (orderBy, column, cast, value) => {
        const asc = await last(() =>
          repository.findPaymentsPage(
            { ...paymentsFilter, orderBy, direction: 'asc' },
            { value, id: uuid },
            10,
          ),
        );
        const desc = await last(() =>
          repository.findPaymentsPage(
            { ...paymentsFilter, orderBy, direction: 'desc' },
            { value, id: uuid },
            10,
          ),
        );

        expect(asc.sql).toContain(
          `WHERE (r.${column} > ?${cast} OR (r.${column} = ?${cast} AND r.id > ?::uuid))`,
        );
        expect(desc.sql).toContain(`ORDER BY r.${column} DESC, r.id DESC`);
      },
    );

    it('drops attempts as soon as a payment only filter is present', async () => {
      const all = await last(() =>
        repository.findPaymentsPage(paymentsFilter, null, 10),
      );
      const bySource = await last(() =>
        repository.findPaymentsPage(
          { ...paymentsFilter, sources: ['WEB_QR'] },
          null,
          10,
        ),
      );
      const byCashier = await last(() =>
        repository.findPaymentsPage(
          { ...paymentsFilter, cashierId: uuid },
          null,
          10,
        ),
      );

      expect(all.sql).toContain('FROM payment_attempts a');
      expect(bySource.sql).not.toContain('FROM payment_attempts a');
      expect(byCashier.sql).not.toContain('FROM payment_attempts a');
      expect(bySource.sql).toContain('p.source IN (?)');
    });

    it.each([
      ['page', () => repository.findPaymentsPage(paymentsFilter, null, 10)],
      ['totals', () => repository.findPaymentStatusTotals(paymentsFilter)],
    ])(
      'bounds the dates inside each arm of the union so the %s query can use the date indexes',
      async (_name, run) => {
        const query = await last(run);
        const flat = query.sql.replace(/\s+/g, ' ');

        expect(flat).toContain(
          '(p.paid_at >= ? AND p.paid_at < ?) OR (p.paid_at IS NULL AND p.created_at >= ? AND p.created_at < ?)',
        );
        expect(flat).toContain('a.created_at >= ? AND a.created_at < ?');
        expect(flat).not.toContain('OR (pa.bill_id = a.bill_id');
        expect(flat.split('NOT EXISTS').length - 1).toBe(2);
        expect(flat).toContain('pa.payment_attempt_id = a.id )');
        expect(flat).toContain('u.event_at >= ?');
        expect(flat).toContain('u.event_at < ?');
      },
    );

    it.each([
      ['page', () => repository.findPaymentsPage(paymentsFilter, null, 10)],
      ['totals', () => repository.findPaymentStatusTotals(paymentsFilter)],
    ])(
      'hides MANUAL attempts left PENDING for more than 10 minutes in the %s query without hiding gateway attempts',
      async (_name, run) => {
        const query = await last(run);
        const flat = query.sql.replace(/\s+/g, ' ');

        expect(flat).toContain(
          "AND NOT ( a.provider = 'MANUAL' AND a.status = 'PENDING' AND a.created_at < NOW() - INTERVAL '10 minutes' )",
        );
        expect(flat).not.toContain("a.provider <> 'MANUAL'");
      },
    );

    it('applies amount, tip, time, weekday, place and search filters to rows and totals alike', async () => {
      const filter = {
        ...paymentsFilter,
        waiterId: uuid,
        tableId: uuid,
        zoneId: uuid,
        minAmount: 100,
        maxAmount: 900,
        hasTip: false,
        timeFromMinute: 60,
        weekdays: [2],
        q: 'mp_1%',
        provider: 'MANUAL',
        status: 'PAID',
      };
      const page = await last(() =>
        repository.findPaymentsPage(filter, null, 10),
      );
      const totals = await last(() =>
        repository.findPaymentStatusTotals(filter),
      );

      for (const query of [page, totals]) {
        expect(query.sql).toContain(`${WAITER_ID_SQL.sql} = ?::uuid`);
        expect(query.sql).toContain('u.amount >= ?::numeric');
        expect(query.sql).toContain('u.amount <= ?::numeric');
        expect(query.sql).toContain('u.tip = 0');
        expect(query.sql).toContain('EXTRACT(ISODOW FROM');
        expect(query.sql).toContain('u.provider_reference');
        expect(query.sql).toContain('u.provider = ?');
        expect(query.sql).toContain('u.status = ?');
        expect(query.values).toEqual(
          expect.arrayContaining(['%mp!_1!%%', 'MANUAL', 'PAID', 100, 900]),
        );
      }
    });
  });
});
