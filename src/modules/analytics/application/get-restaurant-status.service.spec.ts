import { LoginProfileType } from '../../auth/dto/login.dto';
import type { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import type { GetBranchAttentionService } from './get-branch-attention.service';
import { GetRestaurantStatusService } from './get-restaurant-status.service';
import type { RestaurantBranchScopeService } from './restaurant-branch-scope.service';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const clock = { timeZone: 'America/Santiago', businessDayStartHour: 4 };

describe('GetRestaurantStatusService', () => {
  const resolve = jest.fn();
  const tableCountsByBranch = jest.fn();
  const openSessionsByBranch = jest.fn();
  const loadCached = jest.fn();
  const service = new GetRestaurantStatusService(
    { resolve } as unknown as RestaurantBranchScopeService,
    {
      tableCountsByBranch,
      openSessionsByBranch,
    } as unknown as BranchAnalyticsPrismaRepository,
    { loadCached } as unknown as GetBranchAttentionService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    resolve.mockResolvedValue({
      restaurantId: 'restaurant-1',
      coversAllBranches: false,
      branches: [
        { id: 'b1', name: 'Alfa', clock },
        { id: 'b2', name: 'Beta', clock },
      ],
    });
    tableCountsByBranch.mockResolvedValue(
      new Map([['b1', { total: 8, occupied: 3 }]]),
    );
    openSessionsByBranch.mockResolvedValue(new Map([['b1', 2]]));
    loadCached.mockResolvedValue([]);
  });

  it('reads tables and sessions once and zero fills branches without rows', async () => {
    const result = await service.execute(authUser, {});

    expect(tableCountsByBranch).toHaveBeenCalledTimes(1);
    expect(openSessionsByBranch).toHaveBeenCalledTimes(1);
    expect(result.branches[1]).toMatchObject({
      openSessions: 0,
      occupiedTables: 0,
      totalTables: 0,
      attention: { total: 0, items: [] },
    });
    expect(result.totals).toEqual({
      openSessions: 2,
      occupiedTables: 3,
      totalTables: 8,
      attentionTotal: 0,
    });
    expect(result.coversAllBranches).toBe(false);
  });

  it('loads attention with the scope restaurant, one branch at a time', async () => {
    let running = 0;
    let peak = 0;

    loadCached.mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running -= 1;

      return [];
    });
    await service.execute(authUser, {});

    expect(loadCached).toHaveBeenCalledWith('b1', 'restaurant-1');
    expect(loadCached).toHaveBeenCalledWith('b2', 'restaurant-1');
    expect(peak).toBe(1);
  });

  it('counts the payment account alert once at restaurant level and does not mutate the cache', async () => {
    const cachedItems = [
      { kind: 'PAYMENT_ACCOUNT_ERROR', count: 1 },
      { kind: 'STALE_TABLES', count: 2, samples: ['M1', 'M2'] },
    ];

    loadCached.mockResolvedValue(cachedItems);

    const result = await service.execute(authUser, {});

    expect(result.paymentAccountErrors).toBe(1);
    expect(result.branches[0].attention).toEqual({
      total: 2,
      items: [{ kind: 'STALE_TABLES', count: 2 }],
    });
    expect(result.totals.attentionTotal).toBe(2 + 2 + 1);
    expect(cachedItems[1]).toEqual({
      kind: 'STALE_TABLES',
      count: 2,
      samples: ['M1', 'M2'],
    });
  });
});
