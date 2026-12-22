import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import {
  PlatformStatementsScheduler,
  isDraftRunDue,
} from '../infrastructure/platform-statements.scheduler';
import { PlatformStatementsService } from './platform-statements.service';

const RESTAURANT = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Bistro',
  legalName: 'Bistro SpA',
  taxId: '76.123.456-7',
  timezone: 'America/Santiago',
  platformFeeBps: 100,
  status: 'ACTIVE',
  createdAt: new Date('2019-01-01T00:00:00.000Z'),
  feeStatements: [],
};
const ADMIN_ID = '99999999-9999-4999-8999-999999999999';
const BRANCH = { id: 'branch-1', name: 'Centro', restaurantId: RESTAURANT.id };

function build(options: {
  payments?: object[];
  refunds?: object[];
  previous?: object[];
  stored?: object[];
}) {
  const queryRaw = jest.fn();
  queryRaw
    .mockResolvedValueOnce(options.payments ?? [])
    .mockResolvedValueOnce(options.refunds ?? [])
    .mockResolvedValue([]);
  const prisma = {
    restaurant: {
      findMany: jest.fn().mockResolvedValue([RESTAURANT]),
      findUnique: jest.fn().mockResolvedValue(RESTAURANT),
    },
    branch: { findMany: jest.fn().mockResolvedValue([BRANCH]) },
    platformFeeStatement: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce(options.stored ?? [])
        .mockResolvedValue(options.previous ?? []),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(),
    },
    $queryRaw: queryRaw,
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) =>
    work(prisma),
  );
  const audit = { record: jest.fn().mockResolvedValue(undefined) };

  return {
    prisma,
    audit,
    service: new PlatformStatementsService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
    ),
  };
}

function stored(overrides: Record<string, unknown>) {
  return {
    id: 'st-1',
    restaurantId: RESTAURANT.id,
    grossSales: new Prisma.Decimal(500000),
    tipsTotal: new Prisma.Decimal(40000),
    discounts: new Prisma.Decimal(0),
    refundsTotal: new Prisma.Decimal(0),
    carryOverIn: new Prisma.Decimal(0),
    netSales: new Prisma.Decimal(500000),
    feeBps: 100,
    feeAmount: new Prisma.Decimal(5000),
    status: 'ISSUED',
    breakdown: {
      branches: [
        {
          branchId: 'branch-1',
          name: 'Centro',
          grossSales: '500000.00',
          tipsTotal: '40000.00',
          refunds: '0.00',
          netSales: '500000.00',
        },
      ],
      days: [],
      methods: [],
    },
    notes: null,
    issuedAt: new Date('2026-11-01T10:00:00Z'),
    paidAt: null,
    ...overrides,
  };
}

describe('PlatformStatementsService', () => {
  it('computes a live DRAFT row with fee and totals', async () => {
    const { service } = build({
      payments: [{ key: 'branch-1', gross: '1000000', tips: '80000' }],
      refunds: [{ key: 'branch-1', refunds: '200000' }],
    });

    const result = await service.list('2026-10');

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      status: 'DRAFT',
      frozen: false,
      grossSales: '1000000.00',
      tipsTotal: '80000.00',
      refunds: '200000.00',
      netSales: '800000.00',
      feeAmount: '8000.00',
      branches: [{ branchId: 'branch-1', netSales: '800000.00' }],
    });
    expect(result.totals.feeAmount).toBe('8000.00');
  });

  it.each([
    ['2026-09', 100, '10000.00'],
    ['2026-10', 150, '15000.00'],
  ])(
    'charges %s with the rate in force that month',
    async (period, bps, fee) => {
      const { service, prisma } = build({
        payments: [{ key: 'branch-1', gross: '1000000', tips: '0' }],
      });
      prisma.restaurant.findMany.mockResolvedValue([
        {
          ...RESTAURANT,
          feeRates: [
            {
              effectiveMonth: new Date('2026-10-01T00:00:00.000Z'),
              feeBps: 150,
            },
          ],
        },
      ]);

      const result = await service.list(period);

      expect(result.rows[0]).toMatchObject({ feeBps: bps, feeAmount: fee });
    },
  );

  it('counts discounts of paid bills without payments (courtesy)', async () => {
    const { service, prisma } = build({
      payments: [{ key: 'branch-1', gross: '1000000', tips: '0' }],
    });
    prisma.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([{ key: 'branch-1', gross: '1000000', tips: '0' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ key: 'branch-1', discounts: '7000' }])
      .mockResolvedValue([]);

    const result = await service.list('2026-10');
    const sql = (prisma.$queryRaw.mock.calls[2][0] as Prisma.Sql).sql;

    expect(sql).toContain('COUNT(p.id) = 0');
    expect(sql).toContain('b.updated_at');
    expect(result.rows[0].discounts).toBe('7000.00');
  });

  it('carries a negative previous month (live) into this month', async () => {
    const { service, prisma } = build({
      payments: [{ key: 'branch-1', gross: '100000', tips: '0' }],
      refunds: [],
    });
    prisma.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([{ key: 'branch-1', gross: '100000', tips: '0' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { key: RESTAURANT.id, month: '2026-09', gross: '10000' },
      ])
      .mockResolvedValueOnce([
        { key: RESTAURANT.id, month: '2026-09', refunds: '30000' },
      ])
      .mockResolvedValue([]);

    const result = await service.list('2026-10');

    expect(result.rows[0].carryOver).toBe('-20000.00');
    expect(result.rows[0].netSales).toBe('80000.00');
    expect(result.rows[0].feeAmount).toBe('800.00');
  });

  it('chains carry-over through an unfrozen previous month', async () => {
    const { service, prisma } = build({});
    prisma.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([{ key: 'branch-1', gross: '100000', tips: '0' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { key: RESTAURANT.id, month: '2026-09', gross: '10000' },
      ])
      .mockResolvedValueOnce([
        { key: RESTAURANT.id, month: '2026-08', refunds: '50000' },
      ])
      .mockResolvedValue([]);

    const result = await service.list('2026-10');

    expect(result.rows[0].carryOver).toBe('-40000.00');
    expect(result.rows[0].netSales).toBe('60000.00');
  });

  it('computes carry-over with a fixed number of queries and no recursion', async () => {
    const { service, prisma } = build({});

    await service.list('2026-10');

    expect(prisma.$queryRaw.mock.calls.length).toBeLessThanOrEqual(5);
    expect(prisma.platformFeeStatement.findMany).toHaveBeenCalledTimes(2);
    expect(
      prisma.platformFeeStatement.findMany.mock.calls[1][0].where,
    ).toMatchObject({
      status: { not: 'DRAFT' },
      periodMonth: {
        gte: new Date('2025-10-01T00:00:00.000Z'),
        lt: new Date('2026-10-01T00:00:00.000Z'),
      },
    });
  });

  it('finalizes every restaurant from one live computation', async () => {
    const { service, prisma } = build({});
    prisma.restaurant.findMany.mockResolvedValue(
      [1, 2, 3].map((n) => ({
        ...RESTAURANT,
        id: `11111111-1111-4111-8111-11111111111${n}`,
        name: `Bistro ${n}`,
        status: 'ACTIVE',
      })),
    );

    const result = await service.finalize('2020-01', ADMIN_ID);

    expect(result).toEqual({
      period: '2020-01',
      finalized: 3,
      alreadyFrozen: 0,
    });
    expect(prisma.branch.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.platformFeeStatement.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('does not recompute restaurants that are already frozen when finalizing', async () => {
    const { service, prisma } = build({ stored: [stored({})] });
    prisma.restaurant.findMany.mockResolvedValue([
      { ...RESTAURANT, status: 'ACTIVE' },
      {
        ...RESTAURANT,
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Cafe',
        status: 'ACTIVE',
      },
    ]);

    const result = await service.finalize('2020-01', ADMIN_ID);

    expect(result).toEqual({
      period: '2020-01',
      finalized: 1,
      alreadyFrozen: 1,
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('includes inactive restaurants with sales when creating drafts', async () => {
    const { service, prisma } = build({});
    prisma.restaurant.findMany
      .mockReset()
      .mockResolvedValueOnce([{ ...RESTAURANT, status: 'SUSPENDED' }])
      .mockResolvedValueOnce([{ id: RESTAURANT.id }]);

    await service.createDrafts('2026-10');

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const where = prisma.restaurant.findMany.mock.calls[1][0].where;
    expect(where.branches.some.OR).toHaveLength(2);
  });

  it('skips inactive restaurants without activity', async () => {
    const { service, prisma } = build({});
    prisma.restaurant.findMany
      .mockReset()
      .mockResolvedValueOnce([{ ...RESTAURANT, status: 'SUSPENDED' }])
      .mockResolvedValueOnce([]);

    await service.createDrafts('2026-10');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('returns the frozen row for ISSUED statements without querying figures', async () => {
    const { service, prisma } = build({ stored: [stored({})] });

    const result = await service.list('2026-10');

    expect(result.rows[0]).toMatchObject({
      status: 'ISSUED',
      frozen: true,
      feeAmount: '5000.00',
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects malformed periods', async () => {
    const { service } = build({});

    await expect(service.list('2026-13')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuses to finalize a month that has not ended', async () => {
    const { service } = build({});
    const next = new Date();
    const period = service.currentPeriod(next);

    await expect(service.finalize(period, ADMIN_ID)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('finalizes idempotently counting only inserted/updated rows', async () => {
    const { service, prisma } = build({});
    prisma.$executeRaw.mockResolvedValueOnce(0);

    const result = await service.finalize('2020-01', ADMIN_ID);

    expect(result).toEqual({
      period: '2020-01',
      finalized: 0,
      alreadyFrozen: 1,
    });
    const sql = (prisma.$executeRaw.mock.calls[0][0] as Prisma.Sql).sql;
    expect(sql).toContain('ON CONFLICT (restaurant_id, period_month)');
    expect(sql).toContain("WHERE platform_fee_statements.status = 'DRAFT'");
  });

  it('creates drafts with ON CONFLICT DO NOTHING', async () => {
    const { service, prisma } = build({});

    await service.createDrafts('2026-10');

    const sql = (prisma.$executeRaw.mock.calls[0][0] as Prisma.Sql).sql;
    expect(sql).toContain('DO NOTHING');
  });

  describe('restaurant selection', () => {
    const OTHER = {
      ...RESTAURANT,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Zeta',
    };

    it('lists an inactive restaurant that has activity in the period', async () => {
      const { service, prisma } = build({});
      prisma.restaurant.findMany
        .mockReset()
        .mockResolvedValueOnce([{ ...RESTAURANT, status: 'INACTIVE' }])
        .mockResolvedValueOnce([{ id: RESTAURANT.id }]);

      const result = await service.list('2026-10');

      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].restaurantStatus).toBe('INACTIVE');
    });

    it('lists an inactive restaurant that already has a statement without an activity query', async () => {
      const { service, prisma } = build({ stored: [stored({})] });
      prisma.restaurant.findMany.mockReset().mockResolvedValue([
        {
          ...RESTAURANT,
          status: 'INACTIVE',
          feeStatements: [{ id: 'st-1' }],
        },
      ]);

      const result = await service.list('2026-10');

      expect(result.rows).toHaveLength(1);
      expect(prisma.restaurant.findMany).toHaveBeenCalledTimes(1);
    });

    it('hides an inactive restaurant with neither statement nor activity', async () => {
      const { service, prisma } = build({});
      prisma.restaurant.findMany
        .mockReset()
        .mockResolvedValueOnce([{ ...RESTAURANT, status: 'INACTIVE' }])
        .mockResolvedValueOnce([]);

      const result = await service.list('2026-10');

      expect(result.rows).toHaveLength(0);
    });

    it('shows the same restaurants in list and finalize', async () => {
      const { service, prisma } = build({});
      prisma.restaurant.findMany
        .mockReset()
        .mockResolvedValueOnce([RESTAURANT, { ...OTHER, status: 'INACTIVE' }])
        .mockResolvedValueOnce([{ id: OTHER.id }])
        .mockResolvedValueOnce([RESTAURANT, { ...OTHER, status: 'INACTIVE' }])
        .mockResolvedValueOnce([{ id: OTHER.id }]);

      const listed = await service.list('2020-01');
      const finalized = await service.finalize('2020-01', ADMIN_ID);

      expect(listed.rows).toHaveLength(2);
      expect(finalized.finalized + finalized.alreadyFrozen).toBe(2);
    });

    it('does not bill an active restaurant created after the period ended', async () => {
      const { service, prisma } = build({});
      prisma.restaurant.findMany
        .mockReset()
        .mockResolvedValueOnce([
          { ...RESTAURANT, createdAt: new Date('2026-12-01T10:00:00.000Z') },
        ])
        .mockResolvedValueOnce([]);

      const result = await service.finalize('2026-01', ADMIN_ID);

      expect(result).toEqual({
        period: '2026-01',
        finalized: 0,
        alreadyFrozen: 0,
      });
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('keeps an active restaurant created before the period ended', async () => {
      const { service, prisma } = build({});
      prisma.restaurant.findMany.mockReset().mockResolvedValueOnce([
        {
          ...RESTAURANT,
          createdAt: new Date('2026-01-31T10:00:00.000Z'),
        },
      ]);

      const result = await service.finalize('2026-01', ADMIN_ID);

      expect(result.finalized).toBe(1);
    });
  });

  describe('period validation', () => {
    it('rejects future periods in list, detail and export', async () => {
      const { service } = build({});
      const next = service.currentPeriod(
        new Date(Date.now() + 40 * 24 * 60 * 60 * 1000),
      );

      await expect(service.list(next)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.detail(RESTAURANT.id, next)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.exportCsv(next)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('accepts the current period', async () => {
      const { service } = build({});

      await expect(
        service.list(service.currentPeriod()),
      ).resolves.toMatchObject({ rows: expect.any(Array) });
    });
  });

  describe('updateStatus', () => {
    it('marks ISSUED as PAID with a status predicate and one audit row', async () => {
      const { service, prisma, audit } = build({});
      const paidAt = new Date('2026-12-02T10:00:00.000Z');
      prisma.platformFeeStatement.findUnique.mockResolvedValue(stored({}));
      prisma.platformFeeStatement.findUniqueOrThrow.mockResolvedValue(
        stored({ status: 'PAID', paidAt }),
      );

      const row = await service.updateStatus(
        RESTAURANT.id,
        '2026-10',
        'PAID',
        undefined,
        ADMIN_ID,
      );

      expect(row.status).toBe('PAID');
      expect(prisma.platformFeeStatement.updateMany).toHaveBeenCalledWith({
        where: { id: 'st-1', status: 'ISSUED' },
        data: expect.objectContaining({ status: 'PAID' }),
      });
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          restaurantId: RESTAURANT.id,
          actorPlatformAdminId: ADMIN_ID,
          actorStaffUserId: null,
          action: 'PLATFORM_STATEMENT_STATUS_CHANGED',
          entityType: 'PlatformFeeStatement',
          entityId: 'st-1',
          before: expect.objectContaining({ status: 'ISSUED', paidAt: null }),
          after: expect.objectContaining({
            status: 'PAID',
            paidAt: paidAt.toISOString(),
          }),
        }),
      );
    });

    it('keeps the waive note in the audit before of a later void', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(
        stored({ status: 'WAIVED', notes: 'Cortesía de lanzamiento' }),
      );
      prisma.platformFeeStatement.findUniqueOrThrow.mockResolvedValue(
        stored({ status: 'VOID', notes: 'Emitido por error' }),
      );

      await service.updateStatus(
        RESTAURANT.id,
        '2026-10',
        'VOID',
        ' Emitido por error ',
        ADMIN_ID,
      );

      expect(audit.record.mock.calls[0][1]).toMatchObject({
        before: { status: 'WAIVED', notes: 'Cortesía de lanzamiento' },
        after: { status: 'VOID', notes: 'Emitido por error' },
        reason: 'Emitido por error',
      });
    });

    it('answers 409 and records nothing when the statement changed meanwhile', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(stored({}));
      prisma.platformFeeStatement.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateStatus(
          RESTAURANT.id,
          '2026-10',
          'WAIVED',
          'Cortesía',
          ADMIN_ID,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(audit.record).not.toHaveBeenCalled();
      expect(
        prisma.platformFeeStatement.findUniqueOrThrow,
      ).not.toHaveBeenCalled();
    });

    it('rejects invalid transitions without auditing', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(
        stored({ status: 'VOID' }),
      );

      await expect(
        service.updateStatus(
          RESTAURANT.id,
          '2026-10',
          'PAID',
          undefined,
          ADMIN_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('requires notes to waive', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(stored({}));

      await expect(
        service.updateStatus(RESTAURANT.id, '2026-10', 'WAIVED', ' ', ADMIN_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('404s when nothing was issued', async () => {
      const { service, prisma } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(null);

      await expect(
        service.updateStatus(
          RESTAURANT.id,
          '2026-10',
          'PAID',
          undefined,
          ADMIN_ID,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('reissue', () => {
    const voided = (overrides: Record<string, unknown> = {}) =>
      stored({ status: 'VOID', notes: 'Emitido por error', ...overrides });

    it('re-bills a VOID statement from live figures with one audit row', async () => {
      const { service, prisma, audit } = build({
        payments: [{ key: 'branch-1', gross: '1000000', tips: '0' }],
      });
      prisma.platformFeeStatement.findUnique.mockResolvedValue(voided());
      prisma.platformFeeStatement.findUniqueOrThrow.mockResolvedValue(
        stored({
          status: 'ISSUED',
          notes: null,
          netSales: new Prisma.Decimal(1000000),
          feeAmount: new Prisma.Decimal(10000),
        }),
      );

      const row = await service.reissue(RESTAURANT.id, '2026-10', ADMIN_ID);

      expect(row.status).toBe('ISSUED');
      expect(prisma.platformFeeStatement.updateMany).toHaveBeenCalledWith({
        where: { id: 'st-1', status: 'VOID' },
        data: expect.objectContaining({
          status: 'ISSUED',
          notes: null,
          paidAt: null,
          feeAmount: new Prisma.Decimal(10000),
          grossSales: new Prisma.Decimal(1000000),
        }),
      });
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record.mock.calls[0][1]).toMatchObject({
        action: 'PLATFORM_STATEMENT_REISSUED',
        actorPlatformAdminId: ADMIN_ID,
        before: { status: 'VOID', notes: 'Emitido por error' },
        after: { status: 'ISSUED', feeAmount: '10000.00' },
      });
    });

    it('only reissues VOID statements', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(stored({}));

      await expect(
        service.reissue(RESTAURANT.id, '2026-10', ADMIN_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.platformFeeStatement.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('404s without a statement and refuses an unfinished month', async () => {
      const { service, prisma } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(null);

      await expect(
        service.reissue(RESTAURANT.id, '2026-10', ADMIN_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.reissue(RESTAURANT.id, service.currentPeriod(), ADMIN_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('answers 409 when the statement was touched concurrently', async () => {
      const { service, prisma, audit } = build({});
      prisma.platformFeeStatement.findUnique.mockResolvedValue(voided());
      prisma.platformFeeStatement.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.reissue(RESTAURANT.id, '2026-10', ADMIN_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  it('creates drafts only for restaurants without a statement', async () => {
    const { service, prisma } = build({ stored: [stored({})] });
    prisma.restaurant.findMany.mockResolvedValue([
      RESTAURANT,
      {
        ...RESTAURANT,
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Cafe',
      },
    ]);

    const created = await service.createDrafts('2026-10');

    expect(created).toBe(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  describe('finalize audit', () => {
    it('records one audit row with actor and counts when rows were issued', async () => {
      const { service, audit } = build({});

      await service.finalize('2020-01', ADMIN_ID);

      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          restaurantId: null,
          actorPlatformAdminId: ADMIN_ID,
          action: 'PLATFORM_STATEMENTS_FINALIZED',
          entityType: 'PlatformFeeStatementPeriod',
          entityId: '2020-01',
          after: {
            period: '2020-01',
            finalized: 1,
            alreadyFrozen: 0,
            restaurantIds: [RESTAURANT.id],
          },
        }),
      );
    });

    it('records nothing on an idempotent re-run', async () => {
      const { service, prisma, audit } = build({});
      prisma.$executeRaw.mockResolvedValueOnce(0);

      await service.finalize('2020-01', ADMIN_ID);

      expect(audit.record).not.toHaveBeenCalled();
    });

    it('records nothing when finalize is refused', async () => {
      const { service, audit } = build({});

      await expect(
        service.finalize(service.currentPeriod(), ADMIN_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  it('exports CSV with BOM, separator and Spanish headers', async () => {
    const { service } = build({
      payments: [{ key: 'branch-1', gross: '1000000', tips: '0' }],
    });
    const download = await service.exportCsv('2026-10');
    let text = '';

    for await (const chunk of download.stream) {
      text += String(chunk);
    }

    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain(
      'Periodo;Restaurante;RUT/Razon social;Sucursales;Ventas brutas;Propinas;Descuentos;Reembolsos;Arrastre;Ventas netas;Comision;Estado',
    );
    expect(text).toContain(
      '2026-10;Bistro;76.123.456-7 - Bistro SpA;Centro;1000000;0;0;0;0;1000000;10000;Borrador',
    );
    expect(download.filename).toBe('estado-de-cuenta-2026-10.csv');
  });
});

describe('isDraftRunDue', () => {
  it('is due on day 1 after 03:00 Santiago for the previous month', () => {
    expect(isDraftRunDue(new Date('2026-11-01T07:00:00Z'), null)).toEqual({
      due: true,
      period: '2026-10',
    });
  });

  it('is not due before 03:00 local on day 1 or when already run', () => {
    expect(isDraftRunDue(new Date('2026-11-01T05:00:00Z'), null).due).toBe(
      false,
    );
    expect(isDraftRunDue(new Date('2026-11-01T07:00:00Z'), '2026-10').due).toBe(
      false,
    );
  });

  it('catches up later in the month when the day-1 run was missed', () => {
    expect(isDraftRunDue(new Date('2026-11-15T12:00:00Z'), null)).toEqual({
      due: true,
      period: '2026-10',
    });
    expect(isDraftRunDue(new Date('2026-11-15T12:00:00Z'), '2026-10').due).toBe(
      false,
    );
    expect(isDraftRunDue(new Date('2026-12-02T12:00:00Z'), '2026-10')).toEqual({
      due: true,
      period: '2026-11',
    });
  });
});

describe('PlatformStatementsScheduler.tick', () => {
  const build = (createDrafts: jest.Mock) => {
    const statements = { createDrafts } as unknown as PlatformStatementsService;

    return new PlatformStatementsScheduler(
      {} as SchedulerRegistry,
      statements,
      {} as ConfigService,
    );
  };

  it('creates the previous month drafts once after a missed day 1', async () => {
    const createDrafts = jest.fn().mockResolvedValue(2);
    const scheduler = build(createDrafts);

    await scheduler.tick(new Date('2026-11-15T12:00:00Z'));
    await scheduler.tick(new Date('2026-11-15T12:15:00Z'));

    expect(createDrafts).toHaveBeenCalledTimes(1);
    expect(createDrafts).toHaveBeenCalledWith('2026-10');
  });

  it('retries on the next tick when creating drafts fails', async () => {
    const createDrafts = jest
      .fn()
      .mockRejectedValueOnce(new Error('db'))
      .mockResolvedValue(1);
    const scheduler = build(createDrafts);

    await scheduler.tick(new Date('2026-11-01T07:00:00Z'));
    await scheduler.tick(new Date('2026-11-01T07:15:00Z'));
    await scheduler.tick(new Date('2026-11-01T07:30:00Z'));

    expect(createDrafts).toHaveBeenCalledTimes(2);
  });
});
