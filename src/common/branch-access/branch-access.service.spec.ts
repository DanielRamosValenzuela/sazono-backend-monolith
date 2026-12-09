import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import {
  BranchRoleStatus,
  BranchStatus,
  RestaurantStatus,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import type { PrismaService } from '../prisma/prisma.service';
import {
  ACCOUNT_DISABLED_CODE,
  ACCOUNT_DISABLED_MESSAGE,
  BranchAccessService,
  STAFF_ACCESS_CACHE_TTL_MS,
} from './branch-access.service';
import { SupportSessionViewService } from './support-session-view.service';

describe('BranchAccessService', () => {
  const findFirstMock = jest.fn();
  const findManyMock = jest.fn();
  const findUniqueMock = jest.fn();
  const prisma = {
    staffUser: {
      findFirst: findFirstMock,
      findMany: findManyMock,
      findUnique: findUniqueMock,
    },
  } as unknown as PrismaService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const staffRow = (
    branchRoles: Array<{ branchId: string; role: Role }>,
    options: {
      restaurantStatus?: RestaurantStatus;
      inactiveBranchIds?: string[];
      restaurantActiveBranchCount?: number;
    } = {},
  ) => ({
    id: 'staff-1',
    restaurantId: 'restaurant-1',
    status: StaffUserStatus.ACTIVE,
    restaurant: {
      status: options.restaurantStatus ?? RestaurantStatus.ACTIVE,
      _count: {
        branches:
          options.restaurantActiveBranchCount ??
          new Set(
            branchRoles
              .filter(
                (branchRole) =>
                  !options.inactiveBranchIds?.includes(branchRole.branchId),
              )
              .map((branchRole) => branchRole.branchId),
          ).size,
      },
    },
    branchRoles: branchRoles.map((branchRole) => ({
      ...branchRole,
      branch: {
        status: options.inactiveBranchIds?.includes(branchRole.branchId)
          ? BranchStatus.INACTIVE
          : BranchStatus.ACTIVE,
      },
    })),
  });

  let service: BranchAccessService;

  beforeEach(() => {
    jest.useFakeTimers();
    findFirstMock.mockReset();
    findUniqueMock.mockReset();
    findUniqueMock.mockResolvedValue(null);
    const cache = new InMemoryCacheStore();

    service = new BranchAccessService(
      prisma,
      cache,
      new SupportSessionViewService(prisma, cache),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('queries every active role of the staff user once and reuses it', async () => {
    findFirstMock.mockResolvedValue(
      staffRow([
        { branchId: 'branch-1', role: Role.ADMIN },
        { branchId: 'branch-2', role: Role.WAITER },
      ]),
    );

    const first = await service.ensureAccess(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    const second = await service.ensureAccess(authUser, 'branch-2', [
      Role.WAITER,
    ]);

    expect(first).toEqual({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
    expect(second.roles).toEqual([Role.WAITER]);
    expect(findFirstMock).toHaveBeenCalledTimes(1);
    expect(findFirstMock).toHaveBeenCalledWith({
      where: {
        id: 'staff-1',
        restaurantId: 'restaurant-1',
        status: StaffUserStatus.ACTIVE,
      },
      include: {
        restaurant: {
          select: {
            status: true,
            _count: {
              select: { branches: { where: { status: BranchStatus.ACTIVE } } },
            },
          },
        },
        branchRoles: {
          where: { status: BranchRoleStatus.ACTIVE },
          select: {
            branchId: true,
            role: true,
            branch: { select: { status: true } },
          },
        },
      },
    });
  });

  it('reloads after the ttl and stops granting a revoked role', async () => {
    findFirstMock.mockResolvedValueOnce(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

    findFirstMock.mockResolvedValue(null);
    jest.advanceTimersByTime(STAFF_ACCESS_CACHE_TTL_MS + 1);

    await expect(
      service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findFirstMock).toHaveBeenCalledTimes(2);
  });

  it('stops granting immediately after invalidateStaff', async () => {
    findFirstMock.mockResolvedValueOnce(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

    findFirstMock.mockResolvedValue(null);
    await service.invalidateStaff('staff-1');

    await expect(
      service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('drops the cached access of every staff member of the restaurant with invalidateRestaurant', async () => {
    findFirstMock.mockResolvedValueOnce(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

    findManyMock.mockResolvedValue([{ id: 'staff-1' }, { id: 'staff-2' }]);
    findFirstMock.mockResolvedValue(null);
    await service.invalidateRestaurant('restaurant-1');

    expect(findManyMock).toHaveBeenCalledWith({
      where: { restaurantId: 'restaurant-1' },
      select: { id: true },
    });
    await expect(
      service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rechecks the database before denying from a cached entry', async () => {
    findFirstMock.mockResolvedValueOnce(
      staffRow([{ branchId: 'branch-1', role: Role.WAITER }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.WAITER]);

    findFirstMock.mockResolvedValue(
      staffRow([
        { branchId: 'branch-1', role: Role.WAITER },
        { branchId: 'branch-2', role: Role.ADMIN },
      ]),
    );

    const context = await service.ensureAccess(authUser, 'branch-2', [
      Role.ADMIN,
    ]);

    expect(context.roles).toEqual([Role.ADMIN]);
    expect(findFirstMock).toHaveBeenCalledTimes(2);
  });

  it('denies without a second query when the first lookup was fresh', async () => {
    findFirstMock.mockResolvedValue(
      staffRow([{ branchId: 'branch-1', role: Role.WAITER }]),
    );

    await expect(
      service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
    ).rejects.toThrow('No tienes permisos suficientes sobre esta sucursal.');
    expect(findFirstMock).toHaveBeenCalledTimes(1);
  });

  it('rejects non staff profiles without touching the database', async () => {
    await expect(
      service.ensureAccess(
        { ...authUser, profileType: LoginProfileType.PLATFORM_ADMIN },
        'branch-1',
        [Role.ADMIN],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it('builds the staff context from the same cached entry', async () => {
    findFirstMock.mockResolvedValue(
      staffRow([
        { branchId: 'branch-1', role: Role.ADMIN },
        { branchId: 'branch-2', role: Role.WAITER },
      ]),
    );

    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);
    const context = await service.getStaffContext(authUser);

    expect(findFirstMock).toHaveBeenCalledTimes(1);
    expect(context.staffUserId).toBe('staff-1');
    expect([...context.memberBranchIds]).toEqual(['branch-1', 'branch-2']);
    expect([...context.adminBranchIds]).toEqual(['branch-1']);
    expect([...context.roles]).toEqual([Role.ADMIN, Role.WAITER]);
  });

  describe('isRestaurantOwner', () => {
    it('is true for an ADMIN of every branch of the restaurant', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([
          { branchId: 'branch-1', role: Role.ADMIN },
          { branchId: 'branch-2', role: Role.ADMIN },
        ]),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(true);
    });

    it('is false for an ADMIN of only some branches', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          restaurantActiveBranchCount: 2,
        }),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(false);
    });

    it('is false when the other branches are only worked as non-admin', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([
          { branchId: 'branch-1', role: Role.ADMIN },
          { branchId: 'branch-2', role: Role.WAITER },
        ]),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(false);
    });

    it('is false for staff without roles even when the restaurant has no branches', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([], { restaurantActiveBranchCount: 0 }),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(false);
    });

    it('ignores INACTIVE branches the user has no role on', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          restaurantActiveBranchCount: 1,
        }),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(true);
    });

    it('ignores INACTIVE branches the user administers', async () => {
      findFirstMock.mockResolvedValue(
        staffRow(
          [
            { branchId: 'branch-1', role: Role.ADMIN },
            { branchId: 'branch-2', role: Role.ADMIN },
          ],
          { inactiveBranchIds: ['branch-2'], restaurantActiveBranchCount: 1 },
        ),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(true);
      expect([...context.adminBranchIds]).toEqual(['branch-1', 'branch-2']);
    });

    it('is false when an ACTIVE branch has no ADMIN role even if inactive ones are administered', async () => {
      findFirstMock.mockResolvedValue(
        staffRow(
          [
            { branchId: 'branch-1', role: Role.ADMIN },
            { branchId: 'branch-2', role: Role.ADMIN },
          ],
          { inactiveBranchIds: ['branch-2'], restaurantActiveBranchCount: 2 },
        ),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(false);
    });

    it('is true for the ADMIN of a restaurant whose branches are all INACTIVE', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          inactiveBranchIds: ['branch-1'],
          restaurantActiveBranchCount: 0,
        }),
      );

      const context = await service.getStaffContext(authUser);

      expect(context.isRestaurantOwner).toBe(true);
    });

    it('counts only the ACTIVE branches of the restaurant in the query', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );

      await service.getStaffContext(authUser);

      expect(findFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            restaurant: {
              select: {
                status: true,
                _count: {
                  select: { branches: { where: { status: 'ACTIVE' } } },
                },
              },
            },
          }),
        }),
      );
    });

    it('refreshes a cached entry that predates the branch count', async () => {
      const cache = new InMemoryCacheStore();
      await cache.set(
        'staff-access:staff-1',
        {
          staffUserId: 'staff-1',
          restaurantId: 'restaurant-1',
          branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
        },
        STAFF_ACCESS_CACHE_TTL_MS,
      );
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          restaurantActiveBranchCount: 2,
        }),
      );
      const legacyService = new BranchAccessService(
        prisma,
        cache,
        new SupportSessionViewService(prisma, cache),
      );

      const context = await legacyService.getStaffContext(authUser);

      expect(findFirstMock).toHaveBeenCalledTimes(1);
      expect(context.isRestaurantOwner).toBe(false);
    });
  });

  it('rejects the staff context when the user is no longer active', async () => {
    findFirstMock.mockResolvedValue(null);

    await expect(service.getStaffContext(authUser)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('does not reuse a cached entry from another restaurant', async () => {
    findFirstMock.mockResolvedValueOnce(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

    findFirstMock.mockResolvedValue(null);

    await expect(
      service.ensureAccess(
        { ...authUser, restaurantId: 'restaurant-2' },
        'branch-1',
        [Role.ADMIN],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ignores the cache when fresh is requested', async () => {
    findFirstMock.mockResolvedValue(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);
    expect(findFirstMock).toHaveBeenCalledTimes(1);

    findFirstMock.mockResolvedValue(
      staffRow([{ branchId: 'branch-1', role: Role.WAITER }]),
    );

    await expect(
      service.ensureAccess(authUser, 'branch-1', [Role.ADMIN], { fresh: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findFirstMock).toHaveBeenCalledTimes(2);
  });

  it('keeps using the cache without the fresh option', async () => {
    findFirstMock.mockResolvedValue(
      staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
    );
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);
    await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);
    expect(findFirstMock).toHaveBeenCalledTimes(1);
  });
  describe('restaurant and branch status', () => {
    it('answers 401 with a stable code when the restaurant is inactive', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          restaurantStatus: RestaurantStatus.INACTIVE,
        }),
      );

      const attempt = service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

      await expect(attempt).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(attempt).rejects.toMatchObject({
        response: { code: 'RESTAURANT_INACTIVE' },
      });
      await expect(service.getStaffContext(authUser)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('rechecks the database before denying a cached inactive restaurant and recovers on reactivation', async () => {
      findFirstMock.mockResolvedValueOnce(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          restaurantStatus: RestaurantStatus.INACTIVE,
        }),
      );
      await expect(
        service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );

      await expect(
        service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
      ).resolves.toMatchObject({ branchId: 'branch-1' });
      await expect(service.getStaffContext(authUser)).resolves.toMatchObject({
        staffUserId: 'staff-1',
      });
    });

    it('answers 403 with a stable code for an inactive branch and keeps the others working', async () => {
      findFirstMock.mockResolvedValue(
        staffRow(
          [
            { branchId: 'branch-1', role: Role.ADMIN },
            { branchId: 'branch-2', role: Role.ADMIN },
          ],
          { inactiveBranchIds: ['branch-1'] },
        ),
      );

      const attempt = service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);

      await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
      await expect(attempt).rejects.toMatchObject({
        response: { code: 'BRANCH_INACTIVE' },
      });
      await expect(
        service.ensureAccess(authUser, 'branch-2', [Role.ADMIN]),
      ).resolves.toMatchObject({ branchId: 'branch-2' });
    });

    it('keeps inactive branches in the staff context so an admin can reactivate them', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }], {
          inactiveBranchIds: ['branch-1'],
        }),
      );

      const context = await service.getStaffContext(authUser);

      expect([...context.memberBranchIds]).toEqual(['branch-1']);
      expect([...context.adminBranchIds]).toEqual(['branch-1']);
    });

    it('treats a cached entry without status fields as active', async () => {
      const cache = new InMemoryCacheStore();
      await cache.set(
        'staff-access:staff-1',
        {
          staffUserId: 'staff-1',
          restaurantId: 'restaurant-1',
          branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
        },
        STAFF_ACCESS_CACHE_TTL_MS,
      );
      const legacyService = new BranchAccessService(
        prisma,
        cache,
        new SupportSessionViewService(prisma, cache),
      );

      await expect(
        legacyService.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
      ).resolves.toMatchObject({ branchId: 'branch-1' });
      expect(findFirstMock).not.toHaveBeenCalled();
    });
  });

  describe('disabled staff profile', () => {
    const disabledRow = (overrides: Record<string, unknown> = {}) => ({
      status: StaffUserStatus.DISABLED,
      restaurantId: 'restaurant-1',
      ...overrides,
    });

    const caught = async (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: unknown) => error,
      );

    it('answers 401 ACCOUNT_DISABLED from ensureAccess when the profile is disabled', async () => {
      findFirstMock.mockResolvedValue(null);
      findUniqueMock.mockResolvedValue(disabledRow());

      const error = await caught(
        service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
      );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toMatchObject({
        statusCode: 401,
        code: ACCOUNT_DISABLED_CODE,
        message: ACCOUNT_DISABLED_MESSAGE,
      });
      expect(findUniqueMock).toHaveBeenCalledWith({
        where: { id: 'staff-1' },
        select: { status: true, restaurantId: true },
      });
    });

    it('answers 401 ACCOUNT_DISABLED from getStaffContext when the profile is disabled', async () => {
      findFirstMock.mockResolvedValue(null);
      findUniqueMock.mockResolvedValue(disabledRow());

      const error = await caught(service.getStaffContext(authUser));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toMatchObject({
        code: ACCOUNT_DISABLED_CODE,
      });
    });

    it.each([
      ['missing', null],
      ['invited', disabledRow({ status: StaffUserStatus.INVITED })],
      [
        'active but not visible',
        disabledRow({ status: StaffUserStatus.ACTIVE }),
      ],
      [
        'from another restaurant',
        disabledRow({ restaurantId: 'restaurant-2' }),
      ],
    ])('keeps the 403 when the profile is %s', async (_label, row) => {
      findFirstMock.mockResolvedValue(null);
      findUniqueMock.mockResolvedValue(row);

      const first = await caught(
        service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]),
      );
      const second = await caught(service.getStaffContext(authUser));

      expect(first).toBeInstanceOf(ForbiddenException);
      expect(second).toBeInstanceOf(ForbiddenException);
      expect((first as ForbiddenException).message).toBe(
        'El perfil staff autenticado no esta disponible para este restaurante.',
      );
    });

    it('does not run the extra lookup when access resolves', async () => {
      findFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );

      await service.ensureAccess(authUser, 'branch-1', [Role.ADMIN]);
      await service.getStaffContext(authUser);

      expect(findUniqueMock).not.toHaveBeenCalled();
    });

    it('exposes the error builder for other services', async () => {
      findUniqueMock.mockResolvedValue(disabledRow());

      await expect(
        service.unavailableStaffError(authUser),
      ).resolves.toBeInstanceOf(UnauthorizedException);
    });
  });
});
