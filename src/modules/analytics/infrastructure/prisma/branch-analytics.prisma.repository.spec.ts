import { BranchStatus, TableSessionStatus, TableStatus } from '@prisma/client';
import type { BranchTimezoneService } from '../../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import { BranchAnalyticsPrismaRepository } from './branch-analytics.prisma.repository';

describe('BranchAnalyticsPrismaRepository consolidated reads', () => {
  const branchFindMany = jest.fn();
  const tableGroupBy = jest.fn();
  const sessionGroupBy = jest.fn();
  const repository = new BranchAnalyticsPrismaRepository(
    {
      branch: { findMany: branchFindMany },
      table: { groupBy: tableGroupBy },
      tableSession: { groupBy: sessionGroupBy },
    } as unknown as PrismaService,
    {} as BranchTimezoneService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('reads active branches of the restaurant in one statement with a default hour', async () => {
    branchFindMany.mockResolvedValue([
      {
        id: 'b1',
        name: 'Alfa',
        restaurant: { timezone: 'America/Santiago' },
        settings: null,
      },
      {
        id: 'b2',
        name: 'Beta',
        restaurant: { timezone: 'America/Santiago' },
        settings: { businessDayStartHour: 0 },
      },
    ]);

    const rows = await repository.findActiveBranchClocks('r1', ['b1', 'b2']);

    expect(branchFindMany).toHaveBeenCalledTimes(1);
    expect(branchFindMany.mock.calls[0][0].where).toEqual({
      id: { in: ['b1', 'b2'] },
      restaurantId: 'r1',
      status: BranchStatus.ACTIVE,
    });
    expect(rows).toEqual([
      {
        id: 'b1',
        name: 'Alfa',
        clock: { timeZone: 'America/Santiago', businessDayStartHour: 4 },
      },
      {
        id: 'b2',
        name: 'Beta',
        clock: { timeZone: 'America/Santiago', businessDayStartHour: 0 },
      },
    ]);
  });

  it('counts physical tables and occupied ones per branch', async () => {
    tableGroupBy.mockResolvedValue([
      { branchId: 'b1', status: TableStatus.OCCUPIED, _count: { _all: 2 } },
      { branchId: 'b1', status: TableStatus.AVAILABLE, _count: { _all: 3 } },
      { branchId: 'b2', status: TableStatus.AVAILABLE, _count: { _all: 1 } },
    ]);

    const counts = await repository.tableCountsByBranch(['b1', 'b2']);

    expect(tableGroupBy.mock.calls[0][0].where).toEqual({
      branchId: { in: ['b1', 'b2'] },
      isVirtual: false,
    });
    expect(counts.get('b1')).toEqual({ total: 5, occupied: 2 });
    expect(counts.get('b2')).toEqual({ total: 1, occupied: 0 });
  });

  it('counts open non counter sessions per branch', async () => {
    sessionGroupBy.mockResolvedValue([{ branchId: 'b1', _count: { _all: 4 } }]);

    const sessions = await repository.openSessionsByBranch(['b1', 'b2']);

    expect(sessionGroupBy.mock.calls[0][0].where).toEqual({
      branchId: { in: ['b1', 'b2'] },
      status: TableSessionStatus.OPEN,
      isCounter: false,
    });
    expect(sessions.get('b1')).toBe(4);
    expect(sessions.get('b2')).toBeUndefined();
  });
});
