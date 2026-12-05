import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Role, StaffUserStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CreateBranchService } from './create-branch.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

type StaffLookupResult = {
  id: string;
  restaurantId: string;
  status: StaffUserStatus;
  branchRoles: Array<{ branchId: string; role: Role }>;
};

type BranchCreationResult = {
  id: string;
  restaurantId: string;
  name: string;
  address: string | null;
  settings: {
    qrOrderingEnabled: boolean;
    qrPaymentMode: string;
    splitBillEnabled: boolean;
    partialDeliveryEnabled: boolean;
  };
};

type BranchRow = {
  status: 'ACTIVE' | 'INACTIVE';
  staffUserRoles: Array<{ id: string }>;
};

type BranchSpec = { status?: 'ACTIVE' | 'INACTIVE'; admin: boolean };

const toRows = (branches: BranchSpec[]): BranchRow[] =>
  branches.map((branch) => ({
    status: branch.status ?? 'ACTIVE',
    staffUserRoles: branch.admin ? [{ id: 'role' }] : [],
  }));

type TransactionClient = {
  $queryRaw: jest.Mock<
    Promise<Array<{ branch_quota: number; status: string }>>,
    [unknown]
  >;
  branch: {
    findMany: jest.Mock<Promise<BranchRow[]>, [unknown]>;
    create: jest.Mock<Promise<BranchCreationResult>, [unknown]>;
  };
  staffUserBranchRole: {
    create: jest.Mock<Promise<{ id: string }>, [unknown]>;
  };
};

type TransactionCallback = (
  transactionClient: TransactionClient,
) => Promise<BranchCreationResult>;

describe('CreateBranchService', () => {
  const staffUserFindFirstMock = jest.fn<
    Promise<StaffLookupResult | null>,
    [unknown]
  >();
  const transactionMock = jest.fn<
    Promise<BranchCreationResult>,
    [TransactionCallback]
  >();

  const prisma = {
    staffUser: {
      findFirst: staffUserFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  function mockTransaction(options: {
    quota?: number;
    branches?: BranchSpec[];
    lockRows?: Array<{ branch_quota: number; status: string }>;
    createdBranch?: BranchCreationResult;
  }) {
    const queryRawMock = jest
      .fn<Promise<Array<{ branch_quota: number; status: string }>>, [unknown]>()
      .mockResolvedValue(
        options.lockRows ?? [
          { branch_quota: options.quota ?? 5, status: 'ACTIVE' },
        ],
      );
    const findManyMock = jest
      .fn<Promise<BranchRow[]>, [unknown]>()
      .mockResolvedValue(toRows(options.branches ?? []));
    const createBranchMock = jest
      .fn<Promise<BranchCreationResult>, [unknown]>()
      .mockResolvedValue(
        options.createdBranch ?? {
          id: 'branch-new',
          restaurantId: 'restaurant-1',
          name: 'Nueva',
          address: null,
          settings: {
            qrOrderingEnabled: true,
            qrPaymentMode: 'prepaid_order',
            splitBillEnabled: true,
            partialDeliveryEnabled: true,
          },
        },
      );
    const createBranchRoleMock = jest
      .fn<Promise<{ id: string }>, [unknown]>()
      .mockResolvedValue({ id: 'role-new' });

    transactionMock.mockImplementation((callback) =>
      callback({
        $queryRaw: queryRawMock,
        branch: { findMany: findManyMock, create: createBranchMock },
        staffUserBranchRole: { create: createBranchRoleMock },
      }),
    );

    return {
      queryRawMock,
      findManyMock,
      createBranchMock,
      createBranchRoleMock,
    };
  }

  const invalidateRestaurantMock = jest.fn().mockResolvedValue(undefined);
  const unavailableStaffErrorMock = jest.fn();
  const branchAccessService = {
    invalidateRestaurant: invalidateRestaurantMock,
    unavailableStaffError: unavailableStaffErrorMock,
  } as unknown as BranchAccessService;

  const auditRecordMock = jest.fn().mockResolvedValue(undefined);
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  let service: CreateBranchService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreateBranchService(
      prisma,
      branchAccessService,
      auditService,
    );
  });

  const authUser = (profileId: string) => ({
    sub: `auth-${profileId}`,
    profileType: LoginProfileType.STAFF,
    profileId,
    restaurantId: 'restaurant-1',
  });

  it('creates a branch and assigns admin role during bootstrap state', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [],
    });
    const { createBranchMock, createBranchRoleMock } = mockTransaction({
      quota: 5,
      createdBranch: {
        id: 'branch-1',
        restaurantId: 'restaurant-1',
        name: 'Providencia',
        address: 'Av. Providencia 1234',
        settings: {
          qrOrderingEnabled: true,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
        },
      },
    });

    const result = await service.execute(authUser('staff-1'), {
      name: 'Providencia',
      address: 'Av. Providencia 1234',
    });

    expect(result.branchId).toBe('branch-1');
    expect(result.assignedRole).toBe(Role.ADMIN);
    expect(createBranchMock).toHaveBeenCalledTimes(1);
    expect(createBranchRoleMock).toHaveBeenCalledWith({
      data: {
        staffUserId: 'staff-1',
        branchId: 'branch-1',
        role: Role.ADMIN,
        status: 'ACTIVE',
      },
    });
    expect(invalidateRestaurantMock).toHaveBeenCalledWith('restaurant-1');
  });

  it('audits BRANCH_CREATED inside the transaction without a branch id and without diner data', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [],
    });
    mockTransaction({
      quota: 5,
      createdBranch: {
        id: 'branch-1',
        restaurantId: 'restaurant-1',
        name: 'Providencia',
        address: 'Av. Providencia 1234',
        settings: {
          qrOrderingEnabled: false,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
          requireOpenCashSession: false,
        },
      } as BranchCreationResult,
    });

    await service.execute(authUser('staff-1'), {
      name: 'Providencia',
      address: 'Av. Providencia 1234',
    });

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    const [client, input] = auditRecordMock.mock.calls[0] as [
      { staffUserBranchRole: unknown },
      Record<string, unknown>,
    ];
    expect(client).toHaveProperty('staffUserBranchRole');
    expect(input).toEqual({
      restaurantId: 'restaurant-1',
      branchId: null,
      actorStaffUserId: 'staff-1',
      actorRole: Role.ADMIN,
      action: 'BRANCH_CREATED',
      entityType: 'Branch',
      entityId: 'branch-1',
      after: {
        name: 'Providencia',
        address: 'Av. Providencia 1234',
        qrOrderingEnabled: false,
        qrPaymentMode: 'prepaid_order',
        requireOpenCashSession: false,
      },
    });
  });

  it('rejects the creation when the audit write fails and does not drop the cache', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [],
    });
    mockTransaction({ quota: 5 });
    auditRecordMock.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      service.execute(authUser('staff-1'), { name: 'Providencia' }),
    ).rejects.toThrow('audit down');
    expect(invalidateRestaurantMock).not.toHaveBeenCalled();
  });

  it('does not audit a creation that the quota refuses', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    mockTransaction({ quota: 1, branches: [{ admin: true }] });

    await expect(
      service.execute(authUser('staff-1'), { name: 'Otra' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('locks the restaurant row before counting and creating', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-7',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { queryRawMock, findManyMock, createBranchMock } = mockTransaction({
      quota: 2,
      branches: [{ admin: true }],
    });

    await service.execute(authUser('staff-7'), { name: 'Vitacura' });

    const lockOrder = queryRawMock.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(findManyMock.mock.invocationCallOrder[0]);
    expect(findManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      createBranchMock.mock.invocationCallOrder[0],
    );
  });

  it.each([
    [undefined, true],
    [true, true],
    [false, false],
  ])(
    'stores requireOpenCashSession %s as %s for a new branch',
    async (requested, stored) => {
      staffUserFindFirstMock.mockResolvedValue({
        id: 'staff-1',
        restaurantId: 'restaurant-1',
        status: StaffUserStatus.ACTIVE,
        branchRoles: [],
      });
      const { createBranchMock } = mockTransaction({ quota: 5 });

      await service.execute(authUser('staff-1'), {
        name: 'Providencia',
        settings:
          requested === undefined
            ? undefined
            : { requireOpenCashSession: requested },
      });

      expect(createBranchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            settings: {
              create: expect.objectContaining({
                requireOpenCashSession: stored,
              }),
            },
          }),
        }),
      );
    },
  );

  it('answers 401 ACCOUNT_DISABLED when the access service reports a disabled profile', async () => {
    staffUserFindFirstMock.mockResolvedValue(null);
    unavailableStaffErrorMock.mockResolvedValue(
      new UnauthorizedException({
        statusCode: 401,
        code: 'ACCOUNT_DISABLED',
        message: 'Tu cuenta está desactivada.',
      }),
    );

    const error = await service
      .execute(authUser('staff-9'), { name: 'Las Condes' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'ACCOUNT_DISABLED',
    });
    expect(unavailableStaffErrorMock).toHaveBeenCalledWith(authUser('staff-9'));
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('keeps the 403 when the access service reports an unavailable profile', async () => {
    staffUserFindFirstMock.mockResolvedValue(null);
    unavailableStaffErrorMock.mockResolvedValue(
      new ForbiddenException(
        'El perfil staff autenticado no esta disponible para este restaurante.',
      ),
    );

    await expect(
      service.execute(authUser('staff-9'), { name: 'Las Condes' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('rejects a staff user without admin rights when branch roles already exist', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-2',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.WAITER }],
    });

    await expect(
      service.execute(authUser('staff-2'), { name: 'Las Condes' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('rejects when the restaurant already reached its branch quota', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-3',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { createBranchMock, createBranchRoleMock } = mockTransaction({
      quota: 1,
      branches: [{ admin: true }],
    });

    await expect(
      service.execute(authUser('staff-3'), { name: 'Vitacura' }),
    ).rejects.toMatchObject({
      message:
        'Alcanzaste el limite de sucursales de tu plan. Contacta a Sazono para aumentarlo.',
      response: { code: 'BRANCH_QUOTA_REACHED' },
    });
    expect(createBranchMock).not.toHaveBeenCalled();
    expect(createBranchRoleMock).not.toHaveBeenCalled();
    expect(invalidateRestaurantMock).not.toHaveBeenCalled();
  });

  it('rejects a staff user whose roles were all removed once the restaurant already has a branch', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-4',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [],
    });
    const { createBranchMock } = mockTransaction({
      quota: 5,
      branches: [{ admin: false }],
    });

    await expect(
      service.execute(authUser('staff-4'), { name: 'Ñuñoa' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  it('rejects an ADMIN of only some of the restaurant branches with a stable code', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-5',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [
        { branchId: 'branch-1', role: Role.ADMIN },
        { branchId: 'branch-2', role: Role.WAITER },
      ],
    });
    const { createBranchMock } = mockTransaction({
      quota: 5,
      branches: [{ admin: true }, { admin: false }],
    });

    const attempt = service.execute(authUser('staff-5'), { name: 'Vitacura' });

    await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
    await expect(attempt).rejects.toMatchObject({
      response: { code: 'RESTAURANT_OWNER_REQUIRED' },
    });
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  it('lets an ADMIN of every branch create another one', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-6',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [
        { branchId: 'branch-1', role: Role.ADMIN },
        { branchId: 'branch-1', role: Role.CASHIER },
        { branchId: 'branch-2', role: Role.ADMIN },
      ],
    });
    mockTransaction({
      quota: 5,
      branches: [{ admin: true }, { admin: true }],
      createdBranch: {
        id: 'branch-3',
        restaurantId: 'restaurant-1',
        name: 'Vitacura',
        address: null,
        settings: null as never,
      },
    });

    const result = await service.execute(authUser('staff-6'), {
      name: 'Vitacura',
    });

    expect(result.branchId).toBe('branch-3');
  });

  it('fails when the restaurant row cannot be locked', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-8',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { findManyMock, createBranchMock } = mockTransaction({
      lockRows: [],
    });

    await expect(
      service.execute(authUser('staff-8'), { name: 'Vitacura' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(findManyMock).not.toHaveBeenCalled();
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  it('rejects creating a branch while the restaurant is INACTIVE', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-8',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { findManyMock, createBranchMock } = mockTransaction({
      lockRows: [{ branch_quota: 5, status: 'INACTIVE' }],
    });

    await expect(
      service.execute(authUser('staff-8'), { name: 'Vitacura' }),
    ).rejects.toMatchObject({
      status: 401,
      response: { code: 'RESTAURANT_INACTIVE' },
    });
    expect(findManyMock).not.toHaveBeenCalled();
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  describe('inactive branches and concurrent creates', () => {
    const staffRow = (
      branchRoles: Array<{ branchId: string; role: Role }>,
    ) => ({
      id: 'staff-9',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles,
    });

    function statefulRestaurant(
      quota: number,
      initial: Array<{ status: 'ACTIVE' | 'INACTIVE'; admin: boolean }>,
    ) {
      const branches = [...initial];
      let gate: Promise<void> = Promise.resolve();

      transactionMock.mockImplementation((callback) => {
        const run = gate.then(() =>
          callback({
            $queryRaw: jest
              .fn()
              .mockResolvedValue([{ branch_quota: quota, status: 'ACTIVE' }]),
            branch: {
              findMany: jest
                .fn()
                .mockImplementation(() => Promise.resolve(toRows(branches))),
              create: jest.fn().mockImplementation(() => {
                branches.push({ status: 'ACTIVE', admin: false });

                return Promise.resolve({
                  id: `branch-${branches.length}`,
                  restaurantId: 'restaurant-1',
                  name: 'Nueva',
                  address: null,
                  settings: null,
                });
              }),
            },
            staffUserBranchRole: {
              create: jest.fn().mockImplementation(() => {
                branches[branches.length - 1].admin = true;

                return Promise.resolve({ id: 'role' });
              }),
            },
          }),
        );
        gate = run.then(
          () => undefined,
          () => undefined,
        );

        return run;
      });

      return branches;
    }

    it('lets only one of two concurrent creates through when a single slot is left', async () => {
      staffUserFindFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );
      const branches = statefulRestaurant(2, [
        { status: 'ACTIVE', admin: true },
      ]);

      const results = await Promise.allSettled([
        service.execute(authUser('staff-9'), { name: 'Uno' }),
        service.execute(authUser('staff-9'), { name: 'Dos' }),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(branches).toHaveLength(2);
    });

    it('creates every parallel branch the quota allows and refuses the rest only with the quota error', async () => {
      staffUserFindFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );
      const branches = statefulRestaurant(3, [
        { status: 'ACTIVE', admin: true },
      ]);

      const results = await Promise.allSettled(
        ['Uno', 'Dos', 'Tres', 'Cuatro'].map((name) =>
          service.execute(authUser('staff-9'), { name }),
        ),
      );
      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      expect(rejected).toHaveLength(2);

      for (const failure of rejected) {
        expect(failure.reason).toMatchObject({
          message: expect.stringContaining('limite de sucursales') as unknown,
        });
        expect(failure.reason).not.toMatchObject({
          response: { code: 'RESTAURANT_OWNER_REQUIRED' },
        });
      }

      expect(branches).toHaveLength(3);
    });

    it('does not refuse parallel creates of the first branch of a restaurant with a stale empty role list', async () => {
      staffUserFindFirstMock.mockResolvedValue(staffRow([]));
      const branches = statefulRestaurant(2, []);

      const results = await Promise.allSettled([
        service.execute(authUser('staff-9'), { name: 'Uno' }),
        service.execute(authUser('staff-9'), { name: 'Dos' }),
        service.execute(authUser('staff-9'), { name: 'Tres' }),
      ]);
      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({
        message: expect.stringContaining('limite de sucursales') as unknown,
      });
      expect(branches).toHaveLength(2);
    });

    it('ignores INACTIVE branches where the admin has no role when checking ownership', async () => {
      staffUserFindFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );
      const branches = statefulRestaurant(5, [
        { status: 'ACTIVE', admin: true },
        { status: 'INACTIVE', admin: false },
        { status: 'INACTIVE', admin: false },
      ]);

      const result = await service.execute(authUser('staff-9'), {
        name: 'Nueva',
      });

      expect(result.assignedRole).toBe(Role.ADMIN);
      expect(branches).toHaveLength(4);
    });

    it('ignores INACTIVE branches the admin administers', async () => {
      staffUserFindFirstMock.mockResolvedValue(
        staffRow([
          { branchId: 'branch-1', role: Role.ADMIN },
          { branchId: 'branch-2', role: Role.ADMIN },
        ]),
      );
      statefulRestaurant(5, [
        { status: 'ACTIVE', admin: true },
        { status: 'INACTIVE', admin: true },
      ]);

      await expect(
        service.execute(authUser('staff-9'), { name: 'Nueva' }),
      ).resolves.toMatchObject({ assignedRole: Role.ADMIN });
    });

    it('still refuses an admin who misses an ACTIVE branch even when other branches are INACTIVE', async () => {
      staffUserFindFirstMock.mockResolvedValue(
        staffRow([{ branchId: 'branch-1', role: Role.ADMIN }]),
      );
      const branches = statefulRestaurant(5, [
        { status: 'ACTIVE', admin: true },
        { status: 'ACTIVE', admin: false },
        { status: 'INACTIVE', admin: false },
      ]);

      await expect(
        service.execute(authUser('staff-9'), { name: 'Nueva' }),
      ).rejects.toMatchObject({
        response: { code: 'RESTAURANT_OWNER_REQUIRED' },
      });
      expect(branches).toHaveLength(3);
    });
  });
});
