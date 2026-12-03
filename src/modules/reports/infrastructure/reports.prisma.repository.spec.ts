import type { Prisma } from '@prisma/client';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { EMPTY_FILTERS } from '../application/report-types';
import { ReportsPrismaRepository } from './reports.prisma.repository';

describe('ReportsPrismaRepository.findHierarchyLines', () => {
  const queryRawMock = jest.fn();
  const repository = new ReportsPrismaRepository(
    {
      $queryRaw: queryRawMock,
    } as unknown as PrismaService,
    {} as unknown as BranchTimezoneService,
  );
  const start = new Date('2026-07-14T04:00:00.000Z');
  const end = new Date('2026-07-16T04:00:00.000Z');

  async function run(includeModifiers: boolean): Promise<Prisma.Sql> {
    queryRawMock.mockResolvedValue([]);
    await repository.findHierarchyLines({
      ...EMPTY_FILTERS,
      branchId: '11111111-1111-4111-8111-111111111111',
      start,
      end,
      timeZone: 'America/Santiago',
      cashierId: null,
      methods: [],
      includeModifiers,
    });

    return queryRawMock.mock.calls[
      queryRawMock.mock.calls.length - 1
    ][0] as Prisma.Sql;
  }

  beforeEach(() => {
    queryRawMock.mockReset();
  });

  it('counts the price snapshot as is when modifiers are included, because it already holds them', async () => {
    const query = await run(true);

    expect(query.sql).toContain(
      'SUM(oi.price_snapshot * oi.quantity - COALESCE(bi.discount_amount, 0))',
    );
    expect(query.sql).not.toContain('mods.delta) * oi.quantity');
  });

  it('subtracts the modifier deltas per unit when modifiers are excluded', async () => {
    const query = await run(false);

    expect(query.sql).toContain(
      'SUM((oi.price_snapshot - mods.delta) * oi.quantity - COALESCE(bi.discount_amount, 0))',
    );
  });

  it('adds refunded items as negative lines per product from succeeded refunds', async () => {
    await run(true);
    const refundQuery = queryRawMock.mock.calls
      .map((call) => call[0] as Prisma.Sql)
      .find((query) => query.sql.includes('FROM refund_items ri'));

    expect(refundQuery).toBeDefined();
    expect(refundQuery?.sql).toContain(
      '-COALESCE(SUM(ri.amount - 0), 0) AS amount',
    );
    expect(refundQuery?.sql).toContain("r.status = 'SUCCEEDED'");
    expect(refundQuery?.sql).toContain(
      'GROUP BY ri.category_path_snapshot, ri.name_snapshot, ps.name',
    );
  });

  it('subtracts the modifier share of refunded units when modifiers are excluded', async () => {
    await run(false);
    const refundQuery = queryRawMock.mock.calls
      .map((call) => call[0] as Prisma.Sql)
      .find((query) => query.sql.includes('FROM refund_items ri'));

    expect(refundQuery?.sql).toContain(
      '-COALESCE(SUM(ri.amount - ri.quantity * mods.delta), 0) AS amount',
    );
    expect(refundQuery?.sql).toContain(
      'WHERE m.order_item_id = ri.order_item_id',
    );
  });

  it('exposes sold lines without refund lines', async () => {
    queryRawMock.mockResolvedValue([]);
    await repository.findSoldHierarchyLines({
      ...EMPTY_FILTERS,
      branchId: '11111111-1111-4111-8111-111111111111',
      start,
      end,
      timeZone: 'America/Santiago',
      cashierId: null,
      methods: [],
      includeModifiers: true,
    });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect((queryRawMock.mock.calls[0][0] as Prisma.Sql).sql).not.toContain(
      'refund_items',
    );
  });

  it('attributes the sale with MAX(paid_at) of PAID payments over a half open range', async () => {
    const query = await run(true);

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

  it('only sells non cancelled items of charged orders and reports cancelled units apart', async () => {
    const query = await run(true);

    expect(query.sql).toContain("oi.status::text <> 'CANCELLED'");
    expect(query.sql).toContain("oi.status::text = 'CANCELLED'");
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
    const query = await run(true);

    expect(query.sql).toContain(
      'GROUP BY oi.category_path_snapshot, oi.name_snapshot, ps.name',
    );
    expect(query.sql).not.toContain('menu_item_id');
    expect(query.sql).not.toContain('menu_category_id');
  });

  it('keeps every user supplied value as a bound parameter', async () => {
    const query = await run(true);

    expect(query.sql).not.toContain('11111111-1111');
    expect(query.sql).not.toContain('2026-07');
  });
});
