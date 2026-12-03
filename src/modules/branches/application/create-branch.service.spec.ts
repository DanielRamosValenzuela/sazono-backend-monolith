import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, StaffUserStatus } from '@prisma/client';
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

type TransactionClient = {
  $queryRaw: jest.Mock<
    Promise<Array<{ branch_quota: number; status: string }>>,
    [unknown]
  >;
  branch: {
    count: jest.Mock<Promise<number>, [unknown]>;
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
    branchCount?: number;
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
    const countMock = jest
      .fn<Promise<number>, [unknown]>()
      .mockResolvedValue(options.branchCount ?? 0);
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
        branch: { count: countMock, create: createBranchMock },
        staffUserBranchRole: { create: createBranchRoleMock },
      }),
    );

    return {
      queryRawMock,
      countMock,
      createBranchMock,
      createBranchRoleMock,
    };
  }

  const invalidateStaffMock = jest.fn().mockResolvedValue(undefined);
  const branchAccessService = {
    invalidateStaff: invalidateStaffMock,
  } as unknown as BranchAccessService;

  let service: CreateBranchService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreateBranchService(prisma, branchAccessService);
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
      branchCount: 0,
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
    expect(invalidateStaffMock).toHaveBeenCalledWith('staff-1');
  });

  it('locks the restaurant row before counting and creating', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-7',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { queryRawMock, countMock, createBranchMock } = mockTransaction({
      quota: 2,
      branchCount: 1,
    });

    await service.execute(authUser('staff-7'), { name: 'Vitacura' });

    const lockOrder = queryRawMock.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(countMock.mock.invocationCallOrder[0]);
    expect(countMock.mock.invocationCallOrder[0]).toBeLessThan(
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
      const { createBranchMock } = mockTransaction({
        quota: 5,
        branchCount: 0,
      });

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
      branchCount: 1,
    });

    await expect(
      service.execute(authUser('staff-3'), { name: 'Vitacura' }),
    ).rejects.toMatchObject({
      message:
        'Alcanzaste el limite de sucursales de tu plan. Contacta a Sazono para aumentarlo.',
    });
    expect(createBranchMock).not.toHaveBeenCalled();
    expect(createBranchRoleMock).not.toHaveBeenCalled();
    expect(invalidateStaffMock).not.toHaveBeenCalled();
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
      branchCount: 1,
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
      branchCount: 2,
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
      branchCount: 2,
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
    const { countMock, createBranchMock } = mockTransaction({ lockRows: [] });

    await expect(
      service.execute(authUser('staff-8'), { name: 'Vitacura' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(countMock).not.toHaveBeenCalled();
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  it('rejects creating a branch while the restaurant is INACTIVE', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-8',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    const { countMock, createBranchMock } = mockTransaction({
      lockRows: [{ branch_quota: 5, status: 'INACTIVE' }],
    });

    await expect(
      service.execute(authUser('staff-8'), { name: 'Vitacura' }),
    ).rejects.toMatchObject({
      status: 401,
      response: { code: 'RESTAURANT_INACTIVE' },
    });
    expect(countMock).not.toHaveBeenCalled();
    expect(createBranchMock).not.toHaveBeenCalled();
  });

  it('lets only one of two concurrent creates through when a single slot is left', async () => {
    staffUserFindFirstMock.mockResolvedValue({
      id: 'staff-9',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      branchRoles: [{ branchId: 'branch-1', role: Role.ADMIN }],
    });
    let branches = 1;
    let gate: Promise<void> = Promise.resolve();
    transactionMock.mockImplementation((callback) => {
      const run = gate.then(() =>
        callback({
          $queryRaw: jest
            .fn()
            .mockResolvedValue([{ branch_quota: 2, status: 'ACTIVE' }]),
          branch: {
            count: jest
              .fn()
              .mockImplementation(() => Promise.resolve(branches)),
            create: jest.fn().mockImplementation(() => {
              branches += 1;
              return Promise.resolve({
                id: `branch-${branches}`,
                restaurantId: 'restaurant-1',
                name: 'Nueva',
                address: null,
                settings: null,
              });
            }),
          },
          staffUserBranchRole: {
            create: jest.fn().mockResolvedValue({ id: 'role' }),
          },
        }),
      );
      gate = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    });

    const results = await Promise.allSettled([
      service.execute(authUser('staff-9'), { name: 'Uno' }),
      service.execute(authUser('staff-9'), { name: 'Dos' }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(branches).toBe(2);
  });
});
