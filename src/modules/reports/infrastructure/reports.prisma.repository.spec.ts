import type { Prisma } from '@prisma/client';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { EMPTY_FILTERS } from '../application/report-types';
import { ReportsPrismaRepository } from './reports.prisma.repository';

describe('ReportsPrismaRepository hierarchy queries', () => {
  const queryRawMock = jest.fn();
  const repository = new ReportsPrismaRepository(
    {
      $queryRaw: queryRawMock,
    } as unknown as PrismaService,
    {} as unknown as BranchTimezoneService,
  );
  const start = new Date('2026-07-14T04:00:00.000Z');
  const end = new Date('2026-07-16T04:00:00.000Z');
  const filter = {
    ...EMPTY_FILTERS,
    branchId: '11111111-1111-4111-8111-111111111111',
    start,
    end,
    timeZone: 'America/Santiago',
    cashierId: null,
    methods: [],
    includeModifiers: true,
  };

  async function lastQuery(run: () => Promise<unknown>): Promise<Prisma.Sql> {
    queryRawMock.mockResolvedValue([]);
    await run();

    return queryRawMock.mock.calls[
      queryRawMock.mock.calls.length - 1
    ][0] as Prisma.Sql;
  }

  beforeEach(() => {
    queryRawMock.mockReset();
  });

  describe('findCollectedBillLines', () => {
    it('counts the price snapshot as is when modifiers are included, because it already holds them', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).toContain(
        'SUM(oi.price_snapshot * oi.quantity - COALESCE(bi.discount_amount, 0))',
      );
      expect(query.sql).not.toContain('mods.delta) * oi.quantity');
    });

    it('subtracts the modifier deltas per unit when modifiers are excluded', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines({
          ...filter,
          includeModifiers: false,
        }),
      );

      expect(query.sql).toContain(
        'SUM((oi.price_snapshot - mods.delta) * oi.quantity - COALESCE(bi.discount_amount, 0))',
      );
    });

    it('exposes the collected amount of the bill and the modifier value of every line', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).toContain('e.total AS collected');
      expect(query.sql).toContain(
        'COALESCE(SUM(mods.delta * oi.quantity), 0) AS modifiers_amount',
      );
      expect(query.sql).toContain(
        'GROUP BY e.id, e.total, oi.category_path_snapshot, oi.name_snapshot, ps.name',
      );
    });

    it('attributes the sale with MAX(paid_at) of PAID payments over a half open range', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).toContain("lp.status = 'PAID'");
      expect(query.sql).toContain('SELECT MAX(lp.paid_at)');
      expect(query.sql).toContain('eff.closed_at >= ?');
      expect(query.sql).toContain('eff.closed_at < ?');
      expect(query.values).toEqual(
        expect.arrayContaining([
          '11111111-1111-4111-8111-111111111111',
          start,
          end,
        ]),
      );
    });

    it('only sells non cancelled items of charged orders', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).toContain("oi.status::text <> 'CANCELLED'");
      expect(query.values).toEqual(
        expect.arrayContaining([
          'CONFIRMED',
          'ROUTED',
          'IN_PREPARATION',
          'PARTIALLY_READY',
          'READY',
          'DELIVERED',
        ]),
      );
      expect(query.values).not.toContain('AWAITING_PAYMENT');
    });

    it('groups by the snapshot path, never by menu ids', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).toContain('oi.category_path_snapshot');
      expect(query.sql).not.toContain('menu_item_id');
      expect(query.sql).not.toContain('menu_category_id');
    });

    it('keeps every user supplied value as a bound parameter', async () => {
      const query = await lastQuery(() =>
        repository.findCollectedBillLines(filter),
      );

      expect(query.sql).not.toContain('11111111-1111');
      expect(query.sql).not.toContain('2026-07');
    });
  });

  describe('findCancelledQuantityLines', () => {
    it('reports cancelled units apart, with no amount and no sold quantity', async () => {
      const query = await lastQuery(() =>
        repository.findCancelledQuantityLines(filter),
      );

      expect(query.sql).toContain("oi.status::text = 'CANCELLED'");
      expect(query.sql).toContain('0 AS amount');
      expect(query.sql).toContain('0 AS quantity');
      expect(query.sql).toContain(
        'COALESCE(SUM(oi.quantity), 0)::int AS cancelled_quantity',
      );
      expect(query.sql).toContain(
        'GROUP BY oi.category_path_snapshot, oi.name_snapshot, ps.name',
      );
      expect(query.sql).not.toContain('refund_items');
    });
  });

  describe('findCollectedTotal', () => {
    it('sums the collected amount of the same eligible bills', async () => {
      queryRawMock.mockResolvedValue([{ total: '4000' }]);

      const total = await repository.findCollectedTotal(filter);
      const query = queryRawMock.mock.calls[0][0] as Prisma.Sql;

      expect(total.toString()).toBe('4000');
      expect(query.sql).toContain('COALESCE(SUM(e.total), 0) AS total');
      expect(query.sql).toContain('SELECT MAX(lp.paid_at)');
    });
  });

  describe('findDiscountOnlyTotal', () => {
    it('counts and sums the fully discounted bills without payment', async () => {
      queryRawMock.mockResolvedValue([{ bills: 2, amount: '9000' }]);

      const total = await repository.findDiscountOnlyTotal(filter);
      const query = queryRawMock.mock.calls[0][0] as Prisma.Sql;

      expect(total.bills).toBe(2);
      expect(total.amount.toString()).toBe('9000');
      expect(query.sql).toContain('COUNT(*)::int AS bills');
      expect(query.sql).toContain('NOT EXISTS (SELECT 1 FROM payments np');
    });

    it('returns zeros when nothing matches', async () => {
      queryRawMock.mockResolvedValue([]);

      const total = await repository.findDiscountOnlyTotal(filter);

      expect(total.bills).toBe(0);
      expect(total.amount.toString()).toBe('0');
    });
  });

  describe('findRefundItemLines', () => {
    it('adds refunded items as negative lines per product from succeeded refunds', async () => {
      const query = await lastQuery(() =>
        repository.findRefundItemLines(filter),
      );

      expect(query.sql).toContain('FROM refund_items ri');
      expect(query.sql).toContain('-COALESCE(SUM(ri.amount - 0), 0) AS amount');
      expect(query.sql).toContain("r.status = 'SUCCEEDED'");
      expect(query.sql).toContain(
        'GROUP BY ri.category_path_snapshot, ri.name_snapshot, ps.name',
      );
    });

    it('subtracts the modifier share of refunded units when modifiers are excluded', async () => {
      const query = await lastQuery(() =>
        repository.findRefundItemLines({ ...filter, includeModifiers: false }),
      );

      expect(query.sql).toContain(
        '-COALESCE(SUM(ri.amount - ri.quantity * mods.delta), 0) AS amount',
      );
      expect(query.sql).toContain('WHERE m.order_item_id = ri.order_item_id');
    });
  });
});
