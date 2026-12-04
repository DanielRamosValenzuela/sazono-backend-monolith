import { ForbiddenException } from '@nestjs/common';
import { Prisma, Role, TableSessionStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { COUNTER_SESSION_ROLES } from '../domain/counter-table';
import { GetCounterBoardService } from './get-counter-board.service';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

describe('GetCounterBoardService', () => {
  const ensureAccess = jest.fn();
  const findMany = jest.fn();
  const service = new GetCounterBoardService(
    { tableSession: { findMany } } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  function row(
    ticketNumber: number,
    orderStatuses: string[],
    remaining: string,
  ) {
    return {
      id: `s-${ticketNumber}`,
      ticketNumber,
      customerLabel: null,
      status: TableSessionStatus.OPEN,
      openedByStaffUserId: 'staff-1',
      openedAt: new Date(Date.UTC(2026, 7, 1, 10, ticketNumber)),
      bill: {
        id: `b-${ticketNumber}`,
        status: 'OPEN',
        discountAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(5000),
        remainingAmount: new Prisma.Decimal(remaining),
        terminalCharges: [],
      },
      orders: orderStatuses.map((status, index) => ({
        id: `o-${ticketNumber}-${index}`,
        status,
        updatedAt: new Date(Date.UTC(2026, 7, 1, 10, 30)),
      })),
    };
  }

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccess.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.CASHIER],
    });
    findMany.mockResolvedValue([
      row(1, ['READY'], '5000'),
      row(2, ['IN_PREPARATION'], '5000'),
      row(3, ['DELIVERED'], '0'),
    ]);
  });

  it('checks branch access with the counter roles and builds the sections', async () => {
    const board = await service.execute(authUser, { branchId: 'branch-1' });

    expect(ensureAccess).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      COUNTER_SESSION_ROLES,
    );
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(board.totalOpen).toBe(3);
    expect(board.foodPending).toBe(2);
    expect(board.counts).toEqual({ total: 3, ready: 1, active: 1, done: 1 });
    expect(board.sections.ready[0]).toMatchObject({
      tableSessionId: 's-1',
      readiness: 'READY',
    });
  });

  it('filters by the authenticated staff user when mine is true and not otherwise', async () => {
    await service.execute(authUser, { branchId: 'branch-1', mine: true });
    await service.execute(authUser, { branchId: 'branch-1', mine: false });
    await service.execute(authUser, { branchId: 'branch-1' });

    const wheres = findMany.mock.calls.map(
      (call) => (call as [{ where: object }])[0].where,
    );
    expect(wheres[0]).toMatchObject({ openedByStaffUserId: 'staff-1' });
    expect(wheres[1]).not.toHaveProperty('openedByStaffUserId');
    expect(wheres[2]).not.toHaveProperty('openedByStaffUserId');
  });

  it('propagates the role rejection without querying sessions', async () => {
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('passes q, section and limits to the board', async () => {
    const board = await service.execute(authUser, {
      branchId: 'branch-1',
      q: '#2',
      section: 'active',
      limit: 1,
    });

    expect(board.counts).toEqual({ total: 1, ready: 0, active: 1, done: 0 });
    expect(board.sections.ready).toEqual([]);
    expect(board.sections.active).toHaveLength(1);
    expect(board.totalOpen).toBe(3);
  });

  it('serializes identically for identical data', async () => {
    const first = JSON.stringify(
      await service.execute(authUser, { branchId: 'branch-1' }),
    );
    const second = JSON.stringify(
      await service.execute(authUser, { branchId: 'branch-1' }),
    );

    expect(first).toBe(second);
    expect(first).not.toMatch(/serverTime|generatedAt/);
  });
});
