import { BranchStatus } from '@prisma/client';
import {
  BranchAccessService,
  type StaffContext,
} from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { BranchTipConfigService } from './branch-tip-config.service';
import { ListBranchesService } from './list-branches.service';

type BranchLookupResult = {
  id: string;
  restaurantId: string;
  name: string;
  address: string | null;
  status: BranchStatus;
  createdAt: Date;
  updatedAt: Date;
  restaurant?: { timezone: string };
  settings: {
    branchId: string;
    qrOrderingEnabled: boolean;
    qrPaymentMode: string;
    splitBillEnabled: boolean;
    partialDeliveryEnabled: boolean;
    defaultMenuId: string | null;
    createdAt: Date;
    updatedAt: Date;
  } | null;
};

describe('ListBranchesService', () => {
  const branchFindManyMock = jest.fn<
    Promise<BranchLookupResult[]>,
    [unknown]
  >();
  const getStaffContextMock = jest.fn<Promise<StaffContext>, [JwtPayload]>();

  const prisma = {
    branch: {
      findMany: branchFindManyMock,
    },
  } as unknown as PrismaService;
  const branchAccessService = Object.assign(
    Object.create(BranchAccessService.prototype) as BranchAccessService,
    {
      getStaffContext: getStaffContextMock,
    },
  );

  const authUser: JwtPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: ListBranchesService;

  const buildBranch = (
    overrides: Partial<BranchLookupResult> = {},
  ): BranchLookupResult => ({
    id: 'branch-1',
    restaurantId: 'restaurant-1',
    name: 'Providencia',
    address: 'Av. Providencia 1234',
    status: BranchStatus.ACTIVE,
    createdAt: new Date(),
    updatedAt: new Date(),
    restaurant: { timezone: 'America/Bogota' },
    settings: {
      branchId: 'branch-1',
      qrOrderingEnabled: true,
      qrPaymentMode: 'prepaid_order',
      splitBillEnabled: true,
      partialDeliveryEnabled: true,
      defaultMenuId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    ...overrides,
  });

  const tipReadManyMock = jest.fn();
  const tipConfigService = {
    readMany: tipReadManyMock,
  } as unknown as BranchTipConfigService;

  beforeEach(() => {
    jest.clearAllMocks();
    tipReadManyMock.mockResolvedValue(null);
    service = new ListBranchesService(
      prisma,
      branchAccessService,
      tipConfigService,
    );
  });

  it('returns every restaurant branch when the caller owns the restaurant', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1', 'branch-2']),
      adminBranchIds: new Set(['branch-1', 'branch-2']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: true,
    });
    branchFindManyMock.mockResolvedValue([
      buildBranch(),
      buildBranch({
        id: 'branch-2',
        name: 'Las Condes',
        address: null,
        settings: null,
      }),
    ]);

    const result = await service.execute(authUser);

    expect(branchFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'restaurant-1',
        },
        include: {
          settings: true,
          restaurant: { select: { timezone: true } },
        },
      }),
    );
    expect(result).toEqual([
      {
        branchId: 'branch-1',
        restaurantId: 'restaurant-1',
        name: 'Providencia',
        address: 'Av. Providencia 1234',
        status: BranchStatus.ACTIVE,
        settings: {
          qrOrderingEnabled: true,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
          autoDeliverAfterMinutes: null,
          tableAssignmentEnabled: false,
          cashierRefundLimit: null,
          refundTipDefault: false,
          requireOpenCashSession: false,
          businessDayStartHour: 4,
          timeZone: 'America/Bogota',
          openingHours: null,
          discountApprovalPercent: null,
          discountApprovalAmount: null,
        },
      },
      {
        branchId: 'branch-2',
        restaurantId: 'restaurant-1',
        name: 'Las Condes',
        address: null,
        status: BranchStatus.ACTIVE,
        settings: {
          qrOrderingEnabled: true,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
          autoDeliverAfterMinutes: null,
          tableAssignmentEnabled: false,
          cashierRefundLimit: null,
          refundTipDefault: false,
          requireOpenCashSession: false,
          businessDayStartHour: 4,
          timeZone: 'America/Bogota',
          openingHours: null,
          discountApprovalPercent: '10',
          discountApprovalAmount: null,
        },
      },
    ]);
  });

  it('returns only branches with an active role when the caller is not admin', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-2']),
      adminBranchIds: new Set(),
      roles: new Set(['WAITER']),
      isRestaurantOwner: false,
    });
    branchFindManyMock.mockResolvedValue([
      buildBranch({ id: 'branch-2', name: 'Las Condes' }),
    ]);

    const result = await service.execute(authUser);

    expect(branchFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'restaurant-1',
          id: {
            in: ['branch-2'],
          },
        },
      }),
    );
    expect(result).toHaveLength(1);
    expect(result[0].branchId).toBe('branch-2');
  });

  it('limits an ADMIN of only some branches to the branches where they have a role', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(['branch-1']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: false,
    });
    branchFindManyMock.mockResolvedValue([buildBranch()]);

    await service.execute(authUser);

    expect(branchFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'restaurant-1',
          id: {
            in: ['branch-1'],
          },
        },
      }),
    );
  });

  it('returns an empty list when the caller has no active branch roles', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(),
      adminBranchIds: new Set(),
      roles: new Set(),
      isRestaurantOwner: false,
    });

    const result = await service.execute(authUser);

    expect(result).toEqual([]);
    expect(branchFindManyMock).not.toHaveBeenCalled();
  });

  it('adds the suggested tip settings of each branch when the columns exist', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1', 'branch-2']),
      adminBranchIds: new Set(['branch-1']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: false,
    });
    branchFindManyMock.mockResolvedValue([
      buildBranch(),
      buildBranch({ id: 'branch-2', name: 'Las Condes' }),
    ]);
    tipReadManyMock.mockResolvedValue(
      new Map([
        ['branch-1', { tipDefaultPercent: 10, tipPresets: [0, 10, 15] }],
      ]),
    );

    const result = await service.execute(authUser);

    expect(tipReadManyMock).toHaveBeenCalledWith(['branch-1', 'branch-2']);
    expect(result[0].settings).toMatchObject({
      tipDefaultPercent: 10,
      tipPresets: [0, 10, 15],
    });
    expect(result[1].settings).not.toHaveProperty('tipPresets');
  });
});
