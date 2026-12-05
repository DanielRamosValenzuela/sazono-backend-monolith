import { ForbiddenException, type BadRequestException } from '@nestjs/common';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import { RestaurantBranchScopeService } from './restaurant-branch-scope.service';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const clock = { timeZone: 'America/Santiago', businessDayStartHour: 4 };
const row = (id: string, name: string) => ({ id, name, clock });

describe('RestaurantBranchScopeService', () => {
  const getStaffContext = jest.fn();
  const findActiveBranchClocks = jest.fn();
  const service = new RestaurantBranchScopeService(
    { getStaffContext } as unknown as BranchAccessService,
    { findActiveBranchClocks } as unknown as BranchAnalyticsPrismaRepository,
  );
  const context = (admin: string[], owner = false) => ({
    staffUserId: 'staff-1',
    restaurantId: 'restaurant-1',
    memberBranchIds: new Set([...admin, C]),
    adminBranchIds: new Set(admin),
    roles: new Set(),
    isRestaurantOwner: owner,
  });
  const code = async (promise: Promise<unknown>) =>
    promise.catch((error: ForbiddenException | BadRequestException) =>
      error.getResponse(),
    );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('propagates a non staff or inactive restaurant error', async () => {
    getStaffContext.mockRejectedValue(new ForbiddenException('no'));

    await expect(service.resolve(authUser, undefined)).rejects.toThrow('no');
    expect(findActiveBranchClocks).not.toHaveBeenCalled();
  });

  it('requires an admin role on some branch before reading', async () => {
    getStaffContext.mockResolvedValue(context([]));

    await expect(
      code(service.resolve(authUser, undefined)),
    ).resolves.toMatchObject({
      code: 'CONSOLIDATED_ADMIN_REQUIRED',
    });
    expect(findActiveBranchClocks).not.toHaveBeenCalled();
  });

  it('returns the admin subset as a partial view', async () => {
    getStaffContext.mockResolvedValue(context([A, B]));
    findActiveBranchClocks.mockResolvedValue([row(A, 'A'), row(B, 'B')]);

    const result = await service.resolve(authUser, undefined);

    expect(result.branches.map((branch) => branch.id)).toEqual([A, B]);
    expect(result.coversAllBranches).toBe(false);
    expect(findActiveBranchClocks).toHaveBeenCalledWith('restaurant-1', [A, B]);
  });

  it('flags an owner without explicit ids and not with explicit ids', async () => {
    getStaffContext.mockResolvedValue(context([A, B], true));
    findActiveBranchClocks.mockResolvedValue([row(A, 'A'), row(B, 'B')]);

    await expect(service.resolve(authUser, undefined)).resolves.toMatchObject({
      coversAllBranches: true,
    });

    findActiveBranchClocks.mockResolvedValue([row(A, 'A')]);

    await expect(service.resolve(authUser, [A])).resolves.toMatchObject({
      coversAllBranches: false,
    });
  });

  it('gives the same forbidden error for unmanaged, foreign and unknown ids', async () => {
    getStaffContext.mockResolvedValue(context([A, B]));

    for (const id of [C, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']) {
      await expect(
        code(service.resolve(authUser, [id])),
      ).resolves.toMatchObject({
        code: 'CONSOLIDATED_BRANCH_FORBIDDEN',
      });
    }

    expect(findActiveBranchClocks).not.toHaveBeenCalled();
  });

  it('rejects an explicitly requested inactive branch', async () => {
    getStaffContext.mockResolvedValue(context([A, B]));
    findActiveBranchClocks.mockResolvedValue([row(A, 'A')]);

    await expect(
      code(service.resolve(authUser, [A, B])),
    ).resolves.toMatchObject({
      code: 'BRANCH_INACTIVE',
    });
  });

  it('hides inactive branches when no ids are requested and fails when none is active', async () => {
    getStaffContext.mockResolvedValue(context([A, B]));
    findActiveBranchClocks.mockResolvedValue([row(B, 'B')]);

    await expect(service.resolve(authUser, undefined)).resolves.toMatchObject({
      branches: [{ id: B }],
    });

    findActiveBranchClocks.mockResolvedValue([]);

    await expect(
      code(service.resolve(authUser, undefined)),
    ).resolves.toMatchObject({
      code: 'CONSOLIDATED_ADMIN_REQUIRED',
    });
  });

  it('caps the request at 20 branches', async () => {
    const ids = Array.from(
      { length: 21 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );

    getStaffContext.mockResolvedValue(context(ids));

    await expect(code(service.resolve(authUser, ids))).resolves.toMatchObject({
      code: 'CONSOLIDATED_TOO_MANY_BRANCHES',
      max: 20,
    });
    expect(findActiveBranchClocks).not.toHaveBeenCalled();
  });

  it('caps the eligible set at 20 branches', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => row(`id-${i}`, `n${i}`));

    getStaffContext.mockResolvedValue(context(rows.map((r) => r.id)));
    findActiveBranchClocks.mockResolvedValue(rows);

    await expect(
      code(service.resolve(authUser, undefined)),
    ).resolves.toMatchObject({
      code: 'CONSOLIDATED_TOO_MANY_BRANCHES',
    });
  });
});
