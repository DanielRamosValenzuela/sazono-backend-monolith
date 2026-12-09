import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetPlatformMetricsService } from './get-platform-metrics.service';

const D = (value: number): Prisma.Decimal => new Prisma.Decimal(value);

function build(options: {
  monthly?: object[];
  top?: object[];
  fee?: number | null;
}) {
  const prisma = {
    restaurant: {
      count: jest.fn().mockResolvedValueOnce(7).mockResolvedValue(6),
    },
    branch: { count: jest.fn().mockResolvedValue(9) },
    staffUser: { count: jest.fn().mockResolvedValue(30) },
    payment: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { amount: D(1_200_000), tipAmount: D(10_000) },
        _count: { _all: 120 },
      }),
    },
    refund: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { amount: D(154_452), tipAmount: D(4_452) },
      }),
    },
    platformFeeStatement: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { feeAmount: options.fee === null ? null : D(options.fee ?? 0) },
      }),
      count: jest.fn().mockResolvedValue(2),
    },
    lead: { count: jest.fn().mockResolvedValue(3) },
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce(options.monthly ?? [])
      .mockResolvedValueOnce(options.top ?? []),
  };

  return {
    prisma,
    service: new GetPlatformMetricsService(prisma as unknown as PrismaService),
  };
}

describe('GetPlatformMetricsService', () => {
  it('reports net sales: paid minus tips minus successful refunds', async () => {
    const { service } = build({});

    const result = await service.execute(
      true,
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result.totals).toMatchObject({
      restaurants: 7,
      activeRestaurants: 6,
      branches: 9,
      staffUsers: 30,
      paymentsAmount: '1040000.00',
      paymentsCount: 120,
    });
  });

  it('buckets the last 12 months in Santiago time and fills empty months', async () => {
    const { service, prisma } = build({
      monthly: [{ month: '2026-11', amount: D(1_011_624), count: 40 }],
    });

    const result = await service.execute(
      true,
      new Date('2026-12-01T01:00:00Z'),
    );

    expect(result.monthlyPayments).toHaveLength(12);
    expect(result.monthlyPayments[0]).toEqual({
      month: '2025-12',
      amount: '0.00',
      count: 0,
    });
    expect(result.monthlyPayments[11]).toEqual({
      month: '2026-11',
      amount: '1011624.00',
      count: 40,
    });
    const sql = (
      prisma.$queryRaw.mock.calls[0][0] as TemplateStringsArray
    ).join('?');
    expect(sql).toContain('AT TIME ZONE r.timezone');
    expect(sql).toContain('FROM refunds rf');
    expect(sql).toContain('p.amount - p.tip_amount');
  });

  it('exposes the operator revenue of the last closed month and pending work', async () => {
    const { service, prisma } = build({ fee: 10_116 });

    const result = await service.execute(
      true,
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result.totals).toMatchObject({
      lastClosedMonthPeriod: '2026-11',
      lastClosedMonthFee: '10116.00',
      pendingStatementsCount: 2,
      newLeadsCount: 3,
    });
    expect(prisma.platformFeeStatement.aggregate).toHaveBeenCalledWith({
      where: {
        periodMonth: new Date('2026-11-01T00:00:00.000Z'),
        status: { in: ['DRAFT', 'ISSUED', 'PAID'] },
      },
      _sum: { feeAmount: true },
    });
    expect(prisma.platformFeeStatement.count).toHaveBeenCalledWith({
      where: { status: 'ISSUED' },
    });
    expect(prisma.lead.count).toHaveBeenCalledWith({
      where: { status: 'NEW' },
    });
  });

  it('leaves out the operator revenue and does not even read it when the viewer is not an owner', async () => {
    const { service, prisma } = build({ fee: 10_116 });

    const result = await service.execute(
      false,
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result.totals).not.toHaveProperty('lastClosedMonthFee');
    expect(result.totals).not.toHaveProperty('pendingStatementsCount');
    expect(prisma.platformFeeStatement.aggregate).not.toHaveBeenCalled();
    expect(prisma.platformFeeStatement.count).not.toHaveBeenCalled();
    expect(result.totals).toMatchObject({
      restaurants: 7,
      activeRestaurants: 6,
      branches: 9,
      staffUsers: 30,
      paymentsAmount: '1040000.00',
      paymentsCount: 120,
      lastClosedMonthPeriod: '2026-11',
      newLeadsCount: 3,
    });
    expect(result.monthlyPayments).toHaveLength(12);
  });

  it('shows a zero fee when the last closed month has no statements', async () => {
    const { service } = build({ fee: null });

    const result = await service.execute(
      true,
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result.totals.lastClosedMonthFee).toBe('0.00');
  });

  it('maps top restaurants from net amounts', async () => {
    const { service } = build({
      top: [
        { restaurantId: 'r-1', name: 'Bistro', amount: D(500_000), count: 12 },
      ],
    });

    const result = await service.execute(
      true,
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result.topRestaurants).toEqual([
      { restaurantId: 'r-1', name: 'Bistro', amount: '500000.00', count: 12 },
    ]);
  });
});
