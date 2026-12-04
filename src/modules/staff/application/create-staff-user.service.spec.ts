import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Prisma, Role, StaffUserStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { CreateStaffUserService } from './create-staff-user.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

type TransactionClient = {
  staffUser: {
    create: jest.Mock<Promise<{ id: string }>, [unknown]>;
    findUniqueOrThrow: jest.Mock<
      Promise<{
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
      }>,
      [unknown]
    >;
  };
  staffUserBranchRole: {
    createMany: jest.Mock<Promise<{ count: number }>, [unknown]>;
  };
};

type TransactionCallback = (transactionClient: TransactionClient) => Promise<{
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
}>;

describe('CreateStaffUserService', () => {
  const branchFindManyMock = jest.fn();
  const staffFindFirstMock = jest.fn();
  const platformAdminFindFirstMock = jest.fn();
  const transactionMock = jest.fn();
  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const prisma = {
    branch: {
      findMany: branchFindManyMock,
    },
    staffUser: {
      findFirst: staffFindFirstMock,
    },
    platformAdmin: {
      findFirst: platformAdminFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const findUserByEmailMock = jest.fn();
  const createUserMock = jest.fn();
  const deleteUserMock = jest.fn();
  const authProvider = {
    findUserByEmail: findUserByEmailMock,
    createUser: createUserMock,
    deleteUser: deleteUserMock,
  } as unknown as AuthProvider;

  let service: CreateStaffUserService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreateStaffUserService(
      prisma,
      branchAccessService,
      authProvider,
      auditService,
    );
    platformAdminFindFirstMock.mockResolvedValue(null);
    auditRecordMock.mockResolvedValue(undefined);
  });

  it('creates a new auth identity and staff profile', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    branchFindManyMock.mockResolvedValue([
      { id: 'branch-1', name: 'Providencia' },
    ]);
    findUserByEmailMock.mockResolvedValue(null);
    createUserMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@sazonodemo.cl',
    });
    staffFindFirstMock.mockResolvedValue(null);
    const createStaffUserMock = jest
      .fn<Promise<{ id: string }>, [unknown]>()
      .mockResolvedValue({
        id: 'staff-1',
      });
    const findUniqueOrThrowMock = jest
      .fn<
        Promise<{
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
        }>,
        [unknown]
      >()
      .mockResolvedValue({
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-1',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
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
    const createManyMock = jest
      .fn<Promise<{ count: number }>, [unknown]>()
      .mockResolvedValue({ count: 1 });

    transactionMock.mockImplementation((callback: TransactionCallback) =>
      callback({
        staffUser: {
          create: createStaffUserMock,
          findUniqueOrThrow: findUniqueOrThrowMock,
        },
        staffUserBranchRole: {
          createMany: createManyMock,
        },
      }),
    );

    const result = await service.execute(
      {
        sub: 'auth-admin',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
      },
      {
        email: 'Ana@SazonoDemo.cl',
        password: 'Temporal123!',
        firstName: 'Ana',
        lastName: 'Diaz',
        branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
      },
    );

    expect(createUserMock).toHaveBeenCalled();
    expect(result.email).toBe('ana@sazonodemo.cl');
    expect(result.branchRoles).toHaveLength(1);
    expect(platformAdminFindFirstMock).not.toHaveBeenCalled();
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: null,
      actorStaffUserId: 'staff-admin-1',
      actorRole: Role.ADMIN,
      action: 'STAFF_CREATED',
      entityType: 'StaffUser',
      entityId: 'staff-1',
      after: {
        email: 'ana@sazonodemo.cl',
        firstName: 'Ana',
        lastName: 'Diaz',
        linkedExistingIdentity: false,
        branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
      },
    });
  });

  it('reuses an existing auth identity when the email already exists', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    branchFindManyMock.mockResolvedValue([
      { id: 'branch-1', name: 'Providencia' },
    ]);
    findUserByEmailMock.mockResolvedValue({
      authUserId: 'auth-existing',
      email: 'caja@sazonodemo.cl',
    });
    staffFindFirstMock.mockResolvedValue(null);
    const createStaffUserMock = jest
      .fn<Promise<{ id: string }>, [unknown]>()
      .mockResolvedValue({
        id: 'staff-2',
      });
    const findUniqueOrThrowMock = jest
      .fn<
        Promise<{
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
        }>,
        [unknown]
      >()
      .mockResolvedValue({
        id: 'staff-2',
        authUserId: 'auth-existing',
        restaurantId: 'restaurant-1',
        firstName: 'Camila',
        lastName: 'Rojas',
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
    const createManyMock = jest
      .fn<Promise<{ count: number }>, [unknown]>()
      .mockResolvedValue({ count: 1 });

    transactionMock.mockImplementation((callback: TransactionCallback) =>
      callback({
        staffUser: {
          create: createStaffUserMock,
          findUniqueOrThrow: findUniqueOrThrowMock,
        },
        staffUserBranchRole: {
          createMany: createManyMock,
        },
      }),
    );

    const result = await service.execute(
      {
        sub: 'auth-admin',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
      },
      {
        email: 'caja@sazonodemo.cl',
        firstName: 'Camila',
        lastName: 'Rojas',
        branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
      },
    );

    expect(createUserMock).not.toHaveBeenCalled();
    expect(result.authUserId).toBe('auth-existing');
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'STAFF_IDENTITY_LINKED',
        entityId: 'staff-2',
        actorStaffUserId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
        after: {
          branchRoles: [{ branchId: 'branch-1', role: Role.CASHIER }],
        },
      }),
    );
  });

  it('refuses to link an identity that belongs to a platform admin', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    branchFindManyMock.mockResolvedValue([
      { id: 'branch-1', name: 'Providencia' },
    ]);
    findUserByEmailMock.mockResolvedValue({
      authUserId: 'auth-platform',
      email: 'root@sazono.cl',
    });
    platformAdminFindFirstMock.mockResolvedValue({ id: 'platform-1' });

    await expect(
      service.execute(
        {
          sub: 'auth-admin',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-admin-1',
          restaurantId: 'restaurant-1',
        },
        {
          email: 'root@sazono.cl',
          firstName: 'Root',
          lastName: 'Admin',
          branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
        },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('rejects branch assignments outside admin scope', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });

    await expect(
      service.execute(
        {
          sub: 'auth-admin',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-admin-1',
          restaurantId: 'restaurant-1',
        },
        {
          email: 'otro@sazonodemo.cl',
          password: 'Temporal123!',
          firstName: 'Otro',
          lastName: 'Usuario',
          branchRoles: [{ branchId: 'branch-2', role: Role.WAITER }],
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('provider and race failures', () => {
    const authUser = {
      sub: 'auth-admin',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
    };
    const dto = {
      email: 'nueva@sazonodemo.cl',
      password: 'Temporal123!',
      firstName: 'Nueva',
      lastName: 'Persona',
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    };

    beforeEach(() => {
      getStaffContextMock.mockResolvedValue({
        staffUserId: 'staff-admin-1',
        restaurantId: 'restaurant-1',
        adminBranchIds: new Set(['branch-1']),
      });
      branchFindManyMock.mockResolvedValue([
        { id: 'branch-1', name: 'Providencia' },
      ]);
      findUserByEmailMock.mockResolvedValue(null);
      staffFindFirstMock.mockResolvedValue(null);
      deleteUserMock.mockResolvedValue(undefined);
    });

    it('answers 409 and never deletes anything when the provider reports the email as taken by a concurrent request', async () => {
      createUserMock.mockRejectedValue({ status: 422, code: 'email_exists' });

      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteUserMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('answers 409 when the provider fails with a 500 because a concurrent request just created the same email', async () => {
      createUserMock.mockRejectedValue({
        status: 500,
        code: 'unexpected_failure',
        message: 'Database error creating new user',
      });
      findUserByEmailMock.mockResolvedValueOnce(null).mockResolvedValueOnce({
        authUserId: 'auth-winner',
        email: 'nueva@sazonodemo.cl',
      });

      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteUserMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('rethrows the provider failure when the email cannot be found afterwards either', async () => {
      const failure = { status: 500, message: 'Database error' };
      createUserMock.mockRejectedValue(failure);
      findUserByEmailMock
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('lookup down'));

      await expect(service.execute(authUser, dto)).rejects.toBe(failure);
    });

    it('keeps the created identity when a concurrent request already linked a staff profile to it', async () => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-new',
        email: 'nueva@sazonodemo.cl',
      });
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      staffFindFirstMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'staff-winner' });

      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(staffFindFirstMock).toHaveBeenLastCalledWith({
        where: { authUserId: 'auth-new' },
        select: { id: true },
      });
      expect(deleteUserMock).not.toHaveBeenCalled();
    });

    it('answers 400 with a readable message for a password the provider rejects', async () => {
      createUserMock.mockRejectedValue({ status: 422, code: 'weak_password' });

      const error = await service
        .execute(authUser, dto)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toContain('contraseña');
    });

    it('answers 400 for any other provider 4xx and rethrows provider outages', async () => {
      createUserMock.mockRejectedValueOnce({
        status: 400,
        code: 'email_address_invalid',
      });
      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );

      const outage = { status: 503, message: 'upstream' };
      createUserMock.mockRejectedValueOnce(outage);
      await expect(service.execute(authUser, dto)).rejects.toBe(outage);
    });

    it('answers 409 and removes the identity it created when the profile insert loses a unique race', async () => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-new',
        email: 'nueva@sazonodemo.cl',
      });
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteUserMock).toHaveBeenCalledWith('auth-new');
    });

    it('keeps the original error when rolling back the created identity fails too', async () => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-new',
        email: 'nueva@sazonodemo.cl',
      });
      const original = new Error('db down');
      transactionMock.mockRejectedValue(original);
      deleteUserMock.mockRejectedValue(new Error('supabase down'));
      const logSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.execute(authUser, dto)).rejects.toBe(original);
      expect(logSpy).toHaveBeenCalledTimes(1);
      logSpy.mockRestore();
    });

    it('answers 409 for a linked identity that loses the unique race and deletes nothing', async () => {
      findUserByEmailMock.mockResolvedValue({
        authUserId: 'auth-winner',
        email: 'nueva@sazonodemo.cl',
      });
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteUserMock).not.toHaveBeenCalled();
    });
  });
});
