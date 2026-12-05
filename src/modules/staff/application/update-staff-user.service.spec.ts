import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { BranchRoleStatus, Role, StaffUserStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { RefreshSessionService } from '../../auth/application/refresh-session.service';
import { UpdateStaffUserService } from './update-staff-user.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

type StaffUserRecord = {
  id: string;
  authUserId: string;
  restaurantId: string;
  firstName: string;
  lastName: string;
  status: StaffUserStatus;
  branchRoles: Array<{
    branchId: string;
    role: Role;
    branch: {
      id: string;
      name: string;
    };
  }>;
};

describe('UpdateStaffUserService', () => {
  const callOrder: string[] = [];
  const executeRawMock = jest.fn();
  const queryRawMock = jest.fn();
  const staffFindFirstMock = jest.fn();
  const staffCountMock = jest.fn();
  const branchFindManyMock = jest.fn();
  const staffUserUpdateMock = jest.fn();
  const findUniqueOrThrowMock = jest.fn<Promise<StaffUserRecord>, [unknown]>();
  const branchRoleUpdateManyMock = jest.fn();
  const branchRoleCreateManyMock = jest.fn();
  const deviceTokenDeleteManyMock = jest.fn();
  const transactionMock = jest.fn();

  const tx = {
    $executeRaw: executeRawMock,
    $queryRaw: queryRawMock,
    staffUser: {
      findFirst: staffFindFirstMock,
      count: staffCountMock,
      update: staffUserUpdateMock,
      findUniqueOrThrow: findUniqueOrThrowMock,
    },
    branch: {
      findMany: branchFindManyMock,
    },
    staffUserBranchRole: {
      updateMany: branchRoleUpdateManyMock,
      createMany: branchRoleCreateManyMock,
    },
    staffDeviceToken: {
      deleteMany: deviceTokenDeleteManyMock,
    },
  };

  const prisma = {
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const invalidateStaffMock = jest.fn().mockResolvedValue(undefined);
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
    invalidateStaff: invalidateStaffMock,
  } as unknown as BranchAccessService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const getUsersByIdsMock = jest.fn();
  const authProvider = {
    getUsersByIds: getUsersByIdsMock,
  } as unknown as AuthProvider;

  const isAvailableMock = jest.fn();
  const revokeForProfileMock = jest.fn();
  const denyMock = jest.fn();
  const refreshSessions = {
    isAvailable: isAvailableMock,
    revokeForProfile: revokeForProfileMock,
    deny: denyMock,
  } as unknown as RefreshSessionService;

  const authUser = {
    sub: 'auth-admin',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-admin-1',
    restaurantId: 'restaurant-1',
  };

  const adminContext = {
    staffUserId: 'staff-admin-1',
    restaurantId: 'restaurant-1',
    adminBranchIds: new Set(['branch-1']),
  };

  let service: UpdateStaffUserService;

  beforeEach(() => {
    jest.clearAllMocks();
    callOrder.length = 0;
    executeRawMock.mockImplementation(() => {
      callOrder.push('lock');
      return Promise.resolve(1);
    });
    queryRawMock.mockImplementation(() => {
      callOrder.push('rowLock');
      return Promise.resolve([]);
    });
    staffFindFirstMock.mockImplementation(() => {
      callOrder.push('read');
      return Promise.resolve(null);
    });
    staffUserUpdateMock.mockResolvedValue({ id: 'staff-1' });
    branchRoleUpdateManyMock.mockResolvedValue({ count: 1 });
    branchRoleCreateManyMock.mockResolvedValue({ count: 1 });
    getUsersByIdsMock.mockResolvedValue([]);
    deviceTokenDeleteManyMock.mockResolvedValue({ count: 0 });
    isAvailableMock.mockResolvedValue(true);
    revokeForProfileMock.mockResolvedValue([]);
    transactionMock.mockImplementation(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    service = new UpdateStaffUserService(
      prisma,
      branchAccessService,
      authProvider,
      auditService,
      refreshSessions,
    );
    getStaffContextMock.mockResolvedValue(adminContext);
  });

  const noWritesHappened = () => {
    expect(staffUserUpdateMock).not.toHaveBeenCalled();
    expect(branchRoleUpdateManyMock).not.toHaveBeenCalled();
    expect(branchRoleCreateManyMock).not.toHaveBeenCalled();
    expect(deviceTokenDeleteManyMock).not.toHaveBeenCalled();
  };

  it('updates names and replaces branch roles as the full set', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });
    staffCountMock.mockResolvedValue(1);
    branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana Maria',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [
        {
          branchId: 'branch-1',
          role: Role.CASHIER,
          branch: {
            id: 'branch-1',
            name: 'Providencia',
          },
        },
      ],
    });
    getUsersByIdsMock.mockResolvedValue([
      {
        authUserId: 'auth-1',
        email: 'ana@sazonodemo.cl',
      },
    ]);

    const result = await service.execute(authUser, 'staff-1', {
      firstName: 'Ana Maria',
      branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
    });

    expect(getUsersByIdsMock).toHaveBeenCalledWith(['auth-1']);
    expect(branchRoleUpdateManyMock).toHaveBeenCalledTimes(2);
    expect(branchRoleUpdateManyMock).toHaveBeenNthCalledWith(1, {
      where: {
        staffUserId: 'staff-1',
        branchId: { in: ['branch-1'] },
        status: BranchRoleStatus.ACTIVE,
        NOT: [{ branchId: 'branch-1', role: Role.CASHIER }],
      },
      data: {
        status: BranchRoleStatus.INACTIVE,
      },
    });
    expect(branchRoleUpdateManyMock).toHaveBeenNthCalledWith(2, {
      where: {
        staffUserId: 'staff-1',
        OR: [{ branchId: 'branch-1', role: Role.CASHIER }],
      },
      data: {
        status: BranchRoleStatus.ACTIVE,
      },
    });
    expect(branchRoleCreateManyMock).toHaveBeenCalledWith({
      data: [
        {
          staffUserId: 'staff-1',
          branchId: 'branch-1',
          role: Role.CASHIER,
          status: BranchRoleStatus.ACTIVE,
        },
      ],
      skipDuplicates: true,
    });
    expect(invalidateStaffMock).toHaveBeenCalledWith('staff-1');
    expect(result.email).toBe('ana@sazonodemo.cl');
    expect(result.firstName).toBe('Ana Maria');
    expect(result.branchRoles).toEqual([
      {
        branchId: 'branch-1',
        branchName: 'Providencia',
        role: Role.CASHIER,
      },
    ]);
    const actions = auditRecordMock.mock.calls.map(
      ([, input]: [unknown, { action: string }]) => input.action,
    );
    expect(actions).toEqual(['STAFF_UPDATED', 'STAFF_ROLES_CHANGED']);
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'STAFF_ROLES_CHANGED',
        entityId: 'staff-1',
        branchId: null,
        before: {
          branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
        },
        after: {
          branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
        },
      }),
    );
  });

  it('records a status change and skips unchanged fields', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });
    staffCountMock.mockResolvedValue(1);
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.DISABLED,
      branchRoles: [],
    });

    await service.execute(authUser, 'staff-1', {
      firstName: 'Ana',
      status: StaffUserStatus.DISABLED,
    });

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'STAFF_STATUS_CHANGED',
        before: { status: StaffUserStatus.ACTIVE },
        after: { status: StaffUserStatus.DISABLED },
      }),
    );
  });

  it('rejects an update without any field', async () => {
    await expect(
      service.execute(authUser, 'staff-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('returns 404 when the staff user belongs to another restaurant', async () => {
    staffFindFirstMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'staff-external', {
        firstName: 'Otro',
      }),
    ).rejects.toMatchObject({
      response: { code: 'STAFF_USER_NOT_FOUND' },
    });
    noWritesHappened();
  });

  it('rejects disabling your own staff account', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-admin-1',
      authUserId: 'auth-admin',
      restaurantId: 'restaurant-1',
      firstName: 'Admin',
      lastName: 'Uno',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });

    await expect(
      service.execute(authUser, 'staff-admin-1', {
        status: StaffUserStatus.DISABLED,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    noWritesHappened();
  });

  it('rejects removing your own last ADMIN role', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-admin-1',
      authUserId: 'auth-admin',
      restaurantId: 'restaurant-1',
      firstName: 'Admin',
      lastName: 'Uno',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);

    await expect(
      service.execute(authUser, 'staff-admin-1', {
        branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    noWritesHappened();
  });

  it('rejects branch assignments outside admin scope', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });

    await expect(
      service.execute(authUser, 'staff-1', {
        branchRoles: [{ branchId: 'branch-2', role: Role.WAITER }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    noWritesHappened();
  });

  it('rejects leaving the restaurant without any active ADMIN', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-2',
      authUserId: 'auth-2',
      restaurantId: 'restaurant-1',
      firstName: 'Bruno',
      lastName: 'Perez',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);
    staffCountMock.mockResolvedValue(0);

    await expect(
      service.execute(authUser, 'staff-2', {
        branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    noWritesHappened();
  });

  it('allows disabling another staff when other active admins remain', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-2',
      authUserId: 'auth-2',
      restaurantId: 'restaurant-1',
      firstName: 'Bruno',
      lastName: 'Perez',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });
    staffCountMock.mockResolvedValue(1);
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'staff-2',
      authUserId: 'auth-2',
      restaurantId: 'restaurant-1',
      firstName: 'Bruno',
      lastName: 'Perez',
      status: StaffUserStatus.DISABLED,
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
    });
    getUsersByIdsMock.mockResolvedValue([]);

    const result = await service.execute(authUser, 'staff-2', {
      status: StaffUserStatus.DISABLED,
    });

    expect(result.status).toBe(StaffUserStatus.DISABLED);
    expect(result.email).toBeNull();
    expect(branchRoleUpdateManyMock).not.toHaveBeenCalled();
  });

  it('still returns the update when the email lookup fails', async () => {
    staffFindFirstMock.mockResolvedValue({
      id: 'staff-2',
      authUserId: 'auth-2',
      restaurantId: 'restaurant-1',
      firstName: 'Bruno',
      lastName: 'Perez',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });
    staffCountMock.mockResolvedValue(1);
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'staff-2',
      authUserId: 'auth-2',
      restaurantId: 'restaurant-1',
      firstName: 'Bruno',
      lastName: 'Gomez',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [],
    });
    getUsersByIdsMock.mockRejectedValue(new Error('auth down'));

    const result = await service.execute(authUser, 'staff-2', {
      lastName: 'Gomez',
    });

    expect(result.lastName).toBe('Gomez');
    expect(result.email).toBeNull();
  });

  describe('concurrency', () => {
    const waiter = {
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    };

    const resultFor = (
      branchRoles: Array<{ branchId: string; role: Role }>,
    ) => ({
      ...waiter,
      branchRoles: branchRoles.map((branchRole) => ({
        ...branchRole,
        branch: { id: branchRole.branchId, name: branchRole.branchId },
      })),
    });

    beforeEach(() => {
      staffFindFirstMock.mockImplementation(() => {
        callOrder.push('read');
        return Promise.resolve(waiter);
      });
      staffCountMock.mockImplementation(() => {
        callOrder.push('guard');
        return Promise.resolve(1);
      });
      staffUserUpdateMock.mockImplementation(() => {
        callOrder.push('write');
        return Promise.resolve({ id: 'staff-1' });
      });
      branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);
      getUsersByIdsMock.mockResolvedValue([]);
    });

    it('takes the per-restaurant advisory lock before reading the target and judging the last-admin guard', async () => {
      findUniqueOrThrowMock.mockResolvedValue(
        resultFor([{ branchId: 'branch-1', role: Role.CASHIER }]),
      );

      await service.execute(authUser, 'staff-1', {
        firstName: 'Ana Maria',
        branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
      });

      expect(callOrder).toEqual(['lock', 'rowLock', 'read', 'guard', 'write']);
      const lockSql = String(executeRawMock.mock.calls[0][0].values);
      expect(lockSql).toContain('staff-admin:restaurant-1');
    });

    it('row-locks the target and every active admin of the restaurant before the last-admin guard', async () => {
      findUniqueOrThrowMock.mockResolvedValue(
        resultFor([{ branchId: 'branch-1', role: Role.CASHIER }]),
      );

      await service.execute(authUser, 'staff-1', { firstName: 'Ana Maria' });

      expect(queryRawMock).toHaveBeenCalledTimes(1);
      const rowLock = queryRawMock.mock.calls[0][0] as {
        sql: string;
        values: unknown[];
      };
      expect(rowLock.sql).toContain('FOR UPDATE OF s');
      expect(rowLock.sql).toContain("r.role = 'ADMIN'");
      expect(rowLock.values).toEqual(['restaurant-1', 'staff-1']);
    });

    it('judges the guard on the roles read under the lock, not on a stale pre-read', async () => {
      staffFindFirstMock.mockImplementation(() =>
        Promise.resolve({
          ...waiter,
          id: 'staff-2',
          branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
        }),
      );
      staffCountMock.mockResolvedValue(0);

      await expect(
        service.execute(authUser, 'staff-2', {
          branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      noWritesHappened();
    });

    it('only activates the roles that are not already active and only deactivates the ones left out', async () => {
      staffFindFirstMock.mockImplementation(() =>
        Promise.resolve({
          ...waiter,
          branchRoles: [
            { branchId: 'branch-1', role: Role.WAITER },
            { branchId: 'branch-1', role: Role.KITCHEN },
          ],
        }),
      );
      findUniqueOrThrowMock.mockResolvedValue(
        resultFor([
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-1', role: Role.CASHIER },
        ]),
      );

      await service.execute(authUser, 'staff-1', {
        branchRoles: [
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-1', role: Role.CASHIER },
        ],
      });

      expect(branchRoleUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            NOT: [
              { branchId: 'branch-1', role: Role.WAITER },
              { branchId: 'branch-1', role: Role.CASHIER },
            ],
          }),
        }),
      );
      expect(branchRoleCreateManyMock).toHaveBeenCalledTimes(1);
      expect(branchRoleCreateManyMock.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ branchId: 'branch-1', role: Role.CASHIER }),
      ]);
      expect(branchRoleUpdateManyMock.mock.calls[1][0].where.OR).toEqual([
        { branchId: 'branch-1', role: Role.CASHIER },
      ]);
    });

    it('never touches roles on branches the actor does not administer', async () => {
      staffFindFirstMock.mockImplementation(() =>
        Promise.resolve({
          ...waiter,
          branchRoles: [
            { branchId: 'branch-1', role: Role.WAITER },
            { branchId: 'branch-2', role: Role.CASHIER },
          ],
        }),
      );
      findUniqueOrThrowMock.mockResolvedValue(
        resultFor([
          { branchId: 'branch-1', role: Role.KITCHEN },
          { branchId: 'branch-2', role: Role.CASHIER },
        ]),
      );

      await service.execute(authUser, 'staff-1', {
        branchRoles: [{ branchId: 'branch-1', role: Role.KITCHEN }],
      });

      const where = branchRoleUpdateManyMock.mock.calls[0][0].where as {
        branchId: { in: string[] };
      };
      expect(where.branchId).toEqual({ in: ['branch-1'] });
      expect(branchRoleCreateManyMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('disabling', () => {
    const active = (
      id: string,
      branchRoles: Array<{ branchId: string; role: Role }>,
    ) => ({
      id,
      authUserId: `auth-${id}`,
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status: StaffUserStatus.ACTIVE,
      branchRoles,
    });

    beforeEach(() => {
      staffCountMock.mockResolvedValue(1);
      getUsersByIdsMock.mockResolvedValue([]);
    });

    it('removes the device tokens of a user that is disabled', async () => {
      staffFindFirstMock.mockResolvedValue(
        active('staff-1', [{ branchId: 'branch-1', role: Role.WAITER }]),
      );
      findUniqueOrThrowMock.mockResolvedValue({
        ...active('staff-1', []),
        branchRoles: [],
        status: StaffUserStatus.DISABLED,
      });

      await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.DISABLED,
      });

      expect(deviceTokenDeleteManyMock).toHaveBeenCalledWith({
        where: { staffUserId: 'staff-1' },
      });
      expect(branchRoleUpdateManyMock).not.toHaveBeenCalled();
    });

    it('keeps the device tokens on renames, role edits and re-enabling', async () => {
      staffFindFirstMock.mockResolvedValue(
        active('staff-1', [{ branchId: 'branch-1', role: Role.WAITER }]),
      );
      findUniqueOrThrowMock.mockResolvedValue({
        ...active('staff-1', []),
        branchRoles: [],
      });

      await service.execute(authUser, 'staff-1', { firstName: 'Ana Maria' });
      await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.ACTIVE,
      });

      expect(deviceTokenDeleteManyMock).not.toHaveBeenCalled();
    });
  });

  describe('multi-branch scope', () => {
    const waiterOn = (
      id: string,
      branchRoles: Array<{ branchId: string; role: Role }>,
      status: StaffUserStatus = StaffUserStatus.ACTIVE,
    ) => ({
      id,
      authUserId: `auth-${id}`,
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Diaz',
      status,
      branchRoles,
    });

    const renamedResult = (
      branchRoles: Array<{ branchId: string; role: Role }>,
    ) => ({
      ...waiterOn('staff-1', branchRoles),
      branchRoles: branchRoles.map((branchRole) => ({
        ...branchRole,
        branch: { id: branchRole.branchId, name: branchRole.branchId },
      })),
    });

    it('returns 404 for a user that only works in a branch the actor does not administer', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-1', [{ branchId: 'branch-2', role: Role.WAITER }]),
      );

      await expect(
        service.execute(authUser, 'staff-1', { firstName: 'Otro' }),
      ).rejects.toMatchObject({
        response: { code: 'STAFF_USER_NOT_FOUND' },
      });
      noWritesHappened();
    });

    it('refuses to disable a user who is also active in a branch the actor does not administer', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-1', [
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-2', role: Role.WAITER },
        ]),
      );

      const error = await service
        .execute(authUser, 'staff-1', { status: StaffUserStatus.DISABLED })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'STAFF_OUT_OF_SCOPE',
      });
      noWritesHappened();
    });

    it('refuses to touch a user holding ADMIN in a branch the actor does not administer', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-owner', [
          { branchId: 'branch-1', role: Role.ADMIN },
          { branchId: 'branch-2', role: Role.ADMIN },
        ]),
      );

      await expect(
        service.execute(authUser, 'staff-owner', { firstName: 'Dueno' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      noWritesHappened();
    });

    it('lets the actor edit a shared waiter and leaves the other branch role untouched', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-1', [
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-2', role: Role.WAITER },
        ]),
      );
      staffCountMock.mockResolvedValue(1);
      branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);
      findUniqueOrThrowMock.mockResolvedValue(
        renamedResult([
          { branchId: 'branch-1', role: Role.CASHIER },
          { branchId: 'branch-2', role: Role.WAITER },
        ]),
      );
      getUsersByIdsMock.mockResolvedValue([]);

      const result = await service.execute(authUser, 'staff-1', {
        firstName: 'Ana Maria',
        branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
      });

      expect(branchRoleUpdateManyMock).toHaveBeenCalledWith({
        where: {
          staffUserId: 'staff-1',
          branchId: { in: ['branch-1'] },
          status: BranchRoleStatus.ACTIVE,
          NOT: [{ branchId: 'branch-1', role: Role.CASHIER }],
        },
        data: { status: BranchRoleStatus.INACTIVE },
      });
      expect(result.branchRoles.map((role) => role.branchId)).toEqual([
        'branch-1',
      ]);
    });

    it('does not count the other branch ADMIN roles toward the last-admin protection of the actor', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-admin-1', [{ branchId: 'branch-1', role: Role.ADMIN }]),
      );
      branchFindManyMock.mockResolvedValue([{ id: 'branch-1' }]);

      await expect(
        service.execute(authUser, 'staff-admin-1', {
          branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows an owner with ADMIN on every branch to disable a multi-branch user', async () => {
      getStaffContextMock.mockResolvedValue({
        ...adminContext,
        adminBranchIds: new Set(['branch-1', 'branch-2']),
      });
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-1', [
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-2', role: Role.ADMIN },
        ]),
      );
      staffCountMock.mockResolvedValue(1);
      findUniqueOrThrowMock.mockResolvedValue({
        ...renamedResult([{ branchId: 'branch-1', role: Role.WAITER }]),
        status: StaffUserStatus.DISABLED,
      });
      getUsersByIdsMock.mockResolvedValue([]);

      const result = await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.DISABLED,
      });

      expect(result.status).toBe(StaffUserStatus.DISABLED);
    });

    it('keeps a rename of a shared user possible when the status is unchanged', async () => {
      staffFindFirstMock.mockResolvedValue(
        waiterOn('staff-1', [
          { branchId: 'branch-1', role: Role.WAITER },
          { branchId: 'branch-2', role: Role.WAITER },
        ]),
      );
      staffCountMock.mockResolvedValue(1);
      findUniqueOrThrowMock.mockResolvedValue(
        renamedResult([{ branchId: 'branch-1', role: Role.WAITER }]),
      );
      getUsersByIdsMock.mockResolvedValue([]);

      await expect(
        service.execute(authUser, 'staff-1', {
          firstName: 'Ana Maria',
          status: StaffUserStatus.ACTIVE,
        }),
      ).resolves.toMatchObject({ staffUserId: 'staff-1' });
      expect(deviceTokenDeleteManyMock).not.toHaveBeenCalled();
    });
  });

  describe('session revocation on disable', () => {
    const activeWaiter = {
      id: 'staff-1',
      authUserId: 'auth-1',
      restaurantId: 'restaurant-1',
      firstName: 'Ana',
      lastName: 'Perez',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    };

    beforeEach(() => {
      staffFindFirstMock.mockResolvedValue(activeWaiter);
      staffCountMock.mockResolvedValue(1);
      findUniqueOrThrowMock.mockResolvedValue({
        ...activeWaiter,
        status: StaffUserStatus.DISABLED,
        branchRoles: [],
      });
    });

    it('revokes the profile sessions inside the transaction and denies the sids after the commit', async () => {
      const order: string[] = [];
      revokeForProfileMock.mockImplementation(() => {
        order.push('revoke');
        return Promise.resolve(['family-1', 'family-2']);
      });
      denyMock.mockImplementation(() => {
        order.push('deny');
      });
      transactionMock.mockImplementation(
        async (callback: (client: typeof tx) => Promise<unknown>) => {
          const result = await callback(tx);
          order.push('commit');
          return result;
        },
      );

      await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.DISABLED,
      });

      expect(isAvailableMock).toHaveBeenCalledTimes(1);
      expect(revokeForProfileMock).toHaveBeenCalledWith(
        tx,
        'staff',
        'staff-1',
        'ACCOUNT_DISABLED',
      );
      expect(denyMock).toHaveBeenCalledWith(['family-1', 'family-2']);
      expect(order).toEqual(['revoke', 'commit', 'deny']);
    });

    it('still disables the account and revokes nothing when the table does not exist', async () => {
      isAvailableMock.mockResolvedValue(false);

      const result = await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.DISABLED,
      });

      expect(result.status).toBe(StaffUserStatus.DISABLED);
      expect(staffUserUpdateMock).toHaveBeenCalledWith({
        where: { id: 'staff-1' },
        data: { status: StaffUserStatus.DISABLED },
      });
      expect(revokeForProfileMock).not.toHaveBeenCalled();
      expect(denyMock).toHaveBeenCalledWith([]);
    });

    it('does not even probe for changes other than DISABLED', async () => {
      findUniqueOrThrowMock.mockResolvedValue({
        ...activeWaiter,
        branchRoles: [],
      });

      await service.execute(authUser, 'staff-1', { firstName: 'Ana María' });
      await service.execute(authUser, 'staff-1', {
        status: StaffUserStatus.ACTIVE,
      });

      expect(isAvailableMock).not.toHaveBeenCalled();
      expect(revokeForProfileMock).not.toHaveBeenCalled();
    });

    it('does not deny anything when the transaction fails', async () => {
      revokeForProfileMock.mockResolvedValue(['family-1']);
      transactionMock.mockImplementation(
        async (callback: (client: typeof tx) => Promise<unknown>) => {
          await callback(tx);
          throw new Error('commit failed');
        },
      );

      await expect(
        service.execute(authUser, 'staff-1', {
          status: StaffUserStatus.DISABLED,
        }),
      ).rejects.toThrow('commit failed');
      expect(denyMock).not.toHaveBeenCalled();
    });
  });
});
