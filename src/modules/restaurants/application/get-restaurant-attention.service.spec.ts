import { NotFoundException } from '@nestjs/common';
import { BranchStatus, OrderStatus, PaymentStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { GetBranchAttentionService } from '../../analytics/application/get-branch-attention.service';
import { GetRestaurantAttentionService } from './get-restaurant-attention.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const BRANCH_A = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const BRANCH_B = '5b9ce2c8-7584-4bf0-83ce-1d587c9db787';

describe('GetRestaurantAttentionService', () => {
  const restaurantFindUnique = jest.fn();
  const orderFindFirst = jest.fn();
  const paymentFindFirst = jest.fn();
  const loadCached = jest.fn();
  const service = new GetRestaurantAttentionService(
    {
      restaurant: { findUnique: restaurantFindUnique },
      order: { findFirst: orderFindFirst },
      payment: { findFirst: paymentFindFirst },
    } as unknown as PrismaService,
    { loadCached } as unknown as GetBranchAttentionService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    restaurantFindUnique.mockResolvedValue({
      id: RESTAURANT_ID,
      branches: [
        { id: BRANCH_A, name: 'Centro' },
        { id: BRANCH_B, name: 'Costanera' },
      ],
    });
    loadCached.mockResolvedValue([]);
    orderFindFirst.mockResolvedValue(null);
    paymentFindFirst.mockResolvedValue(null);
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
    expect(loadCached).not.toHaveBeenCalled();
  });

  it('reads only the ACTIVE branches of the restaurant', async () => {
    await service.execute(RESTAURANT_ID);

    expect(restaurantFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: RESTAURANT_ID },
        select: expect.objectContaining({
          branches: expect.objectContaining({
            where: { status: BranchStatus.ACTIVE },
            select: { id: true, name: true },
          }),
        }),
      }),
    );
  });

  it('returns the cached attention items of every branch, scoped to the restaurant', async () => {
    loadCached.mockImplementation((branchId: string) =>
      Promise.resolve(
        branchId === BRANCH_A
          ? [{ kind: 'PRINTERS_OFFLINE', count: 2, samples: ['Cocina'] }]
          : [],
      ),
    );

    const result = await service.execute(RESTAURANT_ID);

    expect(loadCached).toHaveBeenCalledWith(BRANCH_A, RESTAURANT_ID);
    expect(loadCached).toHaveBeenCalledWith(BRANCH_B, RESTAURANT_ID);
    expect(result.branches).toEqual([
      {
        branchId: BRANCH_A,
        name: 'Centro',
        items: [{ kind: 'PRINTERS_OFFLINE', count: 2, samples: ['Cocina'] }],
      },
      { branchId: BRANCH_B, name: 'Costanera', items: [] },
    ]);
  });

  it('reports the most recent non-draft order and paid payment across branches', async () => {
    orderFindFirst.mockImplementation(
      ({ where }: { where: { branchId: string } }) =>
        Promise.resolve({
          createdAt: new Date(
            where.branchId === BRANCH_A
              ? '2026-12-08T20:00:00.000Z'
              : '2026-12-09T01:30:00.000Z',
          ),
        }),
    );
    paymentFindFirst.mockImplementation(
      ({ where }: { where: { bill: { branchId: string } } }) =>
        Promise.resolve(
          where.bill.branchId === BRANCH_A
            ? { paidAt: new Date('2026-12-08T21:15:00.000Z') }
            : null,
        ),
    );

    const result = await service.execute(RESTAURANT_ID);

    expect(result.lastOrderAt).toBe('2026-12-09T01:30:00.000Z');
    expect(result.lastPaidAt).toBe('2026-12-08T21:15:00.000Z');
    expect(orderFindFirst).toHaveBeenCalledWith({
      where: { branchId: BRANCH_A, status: { not: OrderStatus.DRAFT } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    expect(paymentFindFirst).toHaveBeenCalledWith({
      where: {
        status: PaymentStatus.PAID,
        paidAt: { not: null },
        bill: { branchId: BRANCH_A },
      },
      orderBy: { paidAt: 'desc' },
      select: { paidAt: true },
    });
  });

  it('returns null dates when the restaurant never sold anything', async () => {
    const result = await service.execute(RESTAURANT_ID);

    expect(result.lastOrderAt).toBeNull();
    expect(result.lastPaidAt).toBeNull();
  });

  it('returns an empty branch list and null dates without active branches', async () => {
    restaurantFindUnique.mockResolvedValue({
      id: RESTAURANT_ID,
      branches: [],
    });

    const result = await service.execute(RESTAURANT_ID);

    expect(result).toEqual({
      branches: [],
      lastOrderAt: null,
      lastPaidAt: null,
    });
    expect(orderFindFirst).not.toHaveBeenCalled();
  });

  it('never leaks identifiers beyond the branch id: only kind, count and readable samples', async () => {
    loadCached.mockResolvedValue([
      { kind: 'STALE_TABLES', count: 1, samples: ['Mesa 4'] },
    ]);

    const result = await service.execute(RESTAURANT_ID);
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('connection');
    expect(serialized).not.toContain('lastError');
    expect(Object.keys(result).sort()).toEqual([
      'branches',
      'lastOrderAt',
      'lastPaidAt',
    ]);
  });
});
