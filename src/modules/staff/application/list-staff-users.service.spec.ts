import { Role, StaffUserStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { ListStaffUsersService } from './list-staff-users.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

describe('ListStaffUsersService', () => {
  const findManyMock = jest.fn();
  const prisma = {
    staffUser: {
      findMany: findManyMock,
    },
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const getUsersByIdsMock = jest.fn();
  const authProvider = {
    getUsersByIds: getUsersByIdsMock,
  } as unknown as AuthProvider;

  let service: ListStaffUsersService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListStaffUsersService(
      prisma,
      branchAccessService,
      authProvider,
    );
  });

  it('returns restaurant staff with active branch roles', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    findManyMock.mockResolvedValue([
      {
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-1',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        pinHash: '$2a$10$hash',
        branchRoles: [
          {
            branchId: 'branch-1',
            role: Role.WAITER,
            branch: {
              id: 'branch-1',
              name: 'Providencia',
            },
          },
        ],
      },
    ]);
    getUsersByIdsMock.mockResolvedValue([
      {
        authUserId: 'auth-1',
        email: 'ana@sazonodemo.cl',
      },
    ]);

    const result = await service.execute({
      sub: 'auth-admin',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
    });

    expect(getUsersByIdsMock).toHaveBeenCalledTimes(1);
    expect(getUsersByIdsMock).toHaveBeenCalledWith(['auth-1']);
    expect(result).toEqual([
      {
        staffUserId: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-1',
        email: 'ana@sazonodemo.cl',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        hasPin: true,
        branchRoles: [
          {
            branchId: 'branch-1',
            branchName: 'Providencia',
            role: Role.WAITER,
          },
        ],
      },
    ]);
  });

  it('reports hasPin false without exposing the hash when no PIN is configured', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    findManyMock.mockResolvedValue([
      {
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-1',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        pinHash: null,
        branchRoles: [],
      },
    ]);
    getUsersByIdsMock.mockResolvedValue([
      { authUserId: 'auth-1', email: null },
    ]);

    const [entry] = await service.execute({
      sub: 'auth-admin',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
    });

    expect(entry.hasPin).toBe(false);
    expect(entry).not.toHaveProperty('pinHash');
  });

  describe('multi-branch scope', () => {
    const member = (
      id: string,
      branchRoles: Array<{ branchId: string; role: Role }>,
    ) => ({
      id,
      authUserId: `auth-${id}`,
      restaurantId: 'restaurant-1',
      firstName: id,
      lastName: 'Test',
      status: StaffUserStatus.ACTIVE,
      branchRoles: branchRoles.map((branchRole) => ({
        ...branchRole,
        branch: { id: branchRole.branchId, name: branchRole.branchId },
      })),
    });

    const staff = [
      member('only-a', [{ branchId: 'branch-a', role: Role.WAITER }]),
      member('only-b', [{ branchId: 'branch-b', role: Role.WAITER }]),
      member('shared', [
        { branchId: 'branch-a', role: Role.CASHIER },
        { branchId: 'branch-b', role: Role.WAITER },
      ]),
      member('no-roles', []),
    ];
    const authUser = {
      sub: 'auth-admin',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
    };

    beforeEach(() => {
      findManyMock.mockResolvedValue(staff);
      getUsersByIdsMock.mockResolvedValue([]);
    });

    it('shows a branch admin only the staff of the administered branches and users without roles', async () => {
      getStaffContextMock.mockResolvedValue({
        staffUserId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
        adminBranchIds: new Set(['branch-a']),
      });

      const result = await service.execute(authUser);

      expect(result.map((item) => item.staffUserId)).toEqual([
        'only-a',
        'shared',
        'no-roles',
      ]);
      expect(
        result
          .find((item) => item.staffUserId === 'shared')
          ?.branchRoles.map((role) => role.branchId),
      ).toEqual(['branch-a']);
    });

    it('shows an owner with ADMIN on every branch the complete team', async () => {
      getStaffContextMock.mockResolvedValue({
        staffUserId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
        adminBranchIds: new Set(['branch-a', 'branch-b']),
      });

      const result = await service.execute(authUser);

      expect(result).toHaveLength(4);
      expect(
        result.find((item) => item.staffUserId === 'shared')?.branchRoles,
      ).toHaveLength(2);
    });
  });
});
