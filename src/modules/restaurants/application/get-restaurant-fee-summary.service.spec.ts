import { NotFoundException } from '@nestjs/common';
import { PlatformFeeStatementStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetRestaurantFeeSummaryService } from './get-restaurant-fee-summary.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const D = (value: number | string) => new Prisma.Decimal(value);

describe('GetRestaurantFeeSummaryService', () => {
  const restaurantFindUnique = jest.fn();
  const service = new GetRestaurantFeeSummaryService({
    restaurant: { findUnique: restaurantFindUnique },
  } as unknown as PrismaService);

  const statement = (overrides: Record<string, unknown> = {}) => ({
    periodMonth: new Date('2026-11-01T00:00:00.000Z'),
    netSales: D('1011624'),
    carryOverIn: D('0'),
    feeBps: 100,
    feeAmount: D('10116'),
    status: PlatformFeeStatementStatus.ISSUED,
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    restaurantFindUnique.mockResolvedValue({ feeStatements: [] });
  });

  it('answers 404 RESTAURANT_NOT_FOUND for an unknown restaurant', async () => {
    restaurantFindUnique.mockResolvedValue(null);

    const error: unknown = await service
      .execute(RESTAURANT_ID)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: 'RESTAURANT_NOT_FOUND',
    });
  });

  it('reads the last 6 issued statements of the restaurant and selects only the summary columns', async () => {
    await service.execute(RESTAURANT_ID);

    expect(restaurantFindUnique).toHaveBeenCalledWith({
      where: { id: RESTAURANT_ID },
      select: {
        feeStatements: {
          where: { status: { not: PlatformFeeStatementStatus.DRAFT } },
          orderBy: { periodMonth: 'desc' },
          take: 6,
          select: {
            periodMonth: true,
            netSales: true,
            carryOverIn: true,
            feeBps: true,
            feeAmount: true,
            status: true,
          },
        },
      },
    });
  });

  it('maps period, net sales, carry over, fee bps, fee amount and status', async () => {
    restaurantFindUnique.mockResolvedValue({
      feeStatements: [
        statement(),
        statement({
          periodMonth: new Date('2026-10-01T00:00:00.000Z'),
          netSales: D('-5000'),
          carryOverIn: D('-20000'),
          feeAmount: D('0'),
          status: PlatformFeeStatementStatus.WAIVED,
        }),
      ],
    });

    const result = await service.execute(RESTAURANT_ID);

    expect(result).toEqual({
      items: [
        {
          period: '2026-11',
          netSales: '1011624.00',
          carryOver: '0.00',
          feeBps: 100,
          feeAmount: '10116.00',
          status: 'ISSUED',
        },
        {
          period: '2026-10',
          netSales: '-5000.00',
          carryOver: '-20000.00',
          feeBps: 100,
          feeAmount: '0.00',
          status: 'WAIVED',
        },
      ],
    });
  });

  it('returns an empty list when nothing was issued yet', async () => {
    expect(await service.execute(RESTAURANT_ID)).toEqual({ items: [] });
  });

  it('never exposes notes, breakdowns, dates of payment or the restaurant', async () => {
    restaurantFindUnique.mockResolvedValue({
      feeStatements: [
        statement({
          notes: 'nota interna del propietario',
          breakdown: { branches: [] },
          restaurantId: RESTAURANT_ID,
          grossSales: D('999'),
          paidAt: new Date(),
        }),
      ],
    });

    const result = await service.execute(RESTAURANT_ID);

    expect(Object.keys(result.items[0]).sort()).toEqual([
      'carryOver',
      'feeAmount',
      'feeBps',
      'netSales',
      'period',
      'status',
    ]);
    expect(JSON.stringify(result)).not.toContain('nota interna');
  });
});
