import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BranchStatus, Prisma, Role } from '@prisma/client';
import {
  BranchAccessService,
  type StaffContext,
} from '../../../common/branch-access/branch-access.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { BranchTipConfigService } from './branch-tip-config.service';
import { UpdateBranchService } from './update-branch.service';

type BranchWithSettingsResult = {
  id: string;
  restaurantId: string;
  name: string;
  address: string | null;
  status: BranchStatus;
  settings: {
    qrOrderingEnabled: boolean;
    qrPaymentMode: string;
    splitBillEnabled: boolean;
    partialDeliveryEnabled: boolean;
    cashierRefundLimit?: Prisma.Decimal | null;
    refundTipDefault?: boolean;
  } | null;
};

type TransactionClient = {
  branch: {
    update: jest.Mock<Promise<{ id: string }>, [unknown]>;
    findUniqueOrThrow: jest.Mock<Promise<BranchWithSettingsResult>, [unknown]>;
  };
  branchSettings: {
    upsert: jest.Mock<Promise<unknown>, [unknown]>;
    findUnique?: jest.Mock<Promise<unknown>, [unknown]>;
  };
};

type TransactionCallback = (
  transactionClient: TransactionClient,
) => Promise<BranchWithSettingsResult>;

describe('UpdateBranchService', () => {
  const branchFindFirstMock = jest.fn<
    Promise<{ id: string } | null>,
    [unknown]
  >();
  const transactionMock = jest.fn<
    Promise<BranchWithSettingsResult>,
    [TransactionCallback]
  >();
  const getStaffContextMock = jest.fn<Promise<StaffContext>, [JwtPayload]>();
  const staffUserFindManyMock = jest.fn<Promise<{ id: string }[]>, [unknown]>();
  const invalidateStaffMock = jest.fn<Promise<void>, [string]>();

  const prisma = {
    branch: {
      findFirst: branchFindFirstMock,
    },
    staffUser: {
      findMany: staffUserFindManyMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const branchAccessService = Object.assign(
    Object.create(BranchAccessService.prototype) as BranchAccessService,
    {
      getStaffContext: getStaffContextMock,
      invalidateStaff: invalidateStaffMock,
    },
  );

  const authUser: JwtPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const adminContext: StaffContext = {
    staffUserId: 'staff-1',
    restaurantId: 'restaurant-1',
    memberBranchIds: new Set(['branch-1']),
    adminBranchIds: new Set(['branch-1']),
    roles: new Set([Role.ADMIN]),
    isRestaurantOwner: true,
  };

  const auditRecordMock = jest.fn().mockResolvedValue(undefined);
  const auditService = { record: auditRecordMock } as unknown as AuditService;
  const invalidateFloorSettingsMock = jest.fn().mockResolvedValue(undefined);
  const branchFloorSettings = {
    invalidate: invalidateFloorSettingsMock,
  } as unknown as BranchFloorSettingsService;
  const invalidateBranchTimezoneMock = jest.fn().mockResolvedValue(undefined);
  const branchTimezone = {
    invalidateBranch: invalidateBranchTimezoneMock,
  } as unknown as BranchTimezoneService;
  const tipReadOneMock = jest.fn();
  const tipEnsureWritableMock = jest.fn();
  const tipWriteMock = jest.fn();
  const tipConfigService = {
    readOne: tipReadOneMock,
    ensureWritable: tipEnsureWritableMock,
    write: tipWriteMock,
  } as unknown as BranchTipConfigService;
  let service: UpdateBranchService;

  beforeEach(() => {
    jest.clearAllMocks();
    tipReadOneMock.mockResolvedValue(null);
    tipEnsureWritableMock.mockResolvedValue(undefined);
    tipWriteMock.mockResolvedValue(undefined);
    staffUserFindManyMock.mockResolvedValue([]);
    invalidateStaffMock.mockResolvedValue(undefined);
    service = new UpdateBranchService(
      prisma,
      branchAccessService,
      auditService,
      branchFloorSettings,
      branchTimezone,
      tipConfigService,
    );
  });

  it('rejects an update without any field to change', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);

    await expect(
      service.execute(authUser, 'branch-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(branchFindFirstMock).not.toHaveBeenCalled();
  });

  it('throws 404 when the branch does not belong to the restaurant', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'branch-other', { name: 'Nueva' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a staff without ADMIN role on the target branch', async () => {
    getStaffContextMock.mockResolvedValue({
      ...adminContext,
      memberBranchIds: new Set(['branch-2']),
      adminBranchIds: new Set(['branch-2']),
    });
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });

    await expect(
      service.execute(authUser, 'branch-1', { name: 'Nueva' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('updates branch fields and merges settings partially', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });

    const branchUpdateMock = jest
      .fn<Promise<{ id: string }>, [unknown]>()
      .mockResolvedValue({ id: 'branch-1' });
    const settingsUpsertMock = jest
      .fn<Promise<{ branchId: string }>, [unknown]>()
      .mockResolvedValue({ branchId: 'branch-1' });
    const branchFindUniqueOrThrowMock = jest
      .fn<Promise<BranchWithSettingsResult>, [unknown]>()
      .mockResolvedValue({
        id: 'branch-1',
        restaurantId: 'restaurant-1',
        name: 'Providencia Renovada',
        address: null,
        status: BranchStatus.INACTIVE,
        settings: {
          qrOrderingEnabled: false,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
        },
      });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: branchUpdateMock,
          findUniqueOrThrow: branchFindUniqueOrThrowMock,
        },
        branchSettings: {
          upsert: settingsUpsertMock,
        },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      name: 'Providencia Renovada',
      address: null,
      status: BranchStatus.INACTIVE,
      settings: {
        qrOrderingEnabled: false,
      },
    });

    expect(invalidateFloorSettingsMock).toHaveBeenCalledWith('branch-1');
    expect(invalidateBranchTimezoneMock).toHaveBeenCalledWith('branch-1');
    expect(branchUpdateMock).toHaveBeenCalledWith({
      where: {
        id: 'branch-1',
      },
      data: {
        name: 'Providencia Renovada',
        address: null,
        status: BranchStatus.INACTIVE,
      },
    });
    expect(settingsUpsertMock).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
      },
      update: {
        qrOrderingEnabled: false,
      },
      create: {
        branchId: 'branch-1',
        qrOrderingEnabled: false,
        qrPaymentMode: 'prepaid_order',
        splitBillEnabled: true,
        partialDeliveryEnabled: true,
        autoDeliverAfterMinutes: null,
        tableAssignmentEnabled: false,
        cashierRefundLimit: null,
        refundTipDefault: false,
      },
    });
    expect(result).toEqual({
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
      name: 'Providencia Renovada',
      address: null,
      status: BranchStatus.INACTIVE,
      settings: {
        qrOrderingEnabled: false,
        qrPaymentMode: 'prepaid_order',
        splitBillEnabled: true,
        partialDeliveryEnabled: true,
        autoDeliverAfterMinutes: null,
        tableAssignmentEnabled: false,
        cashierRefundLimit: null,
        refundTipDefault: false,
        discountApprovalPercent: null,
        discountApprovalAmount: null,
        requireOpenCashSession: false,
        businessDayStartHour: 4,
      },
    });
  });

  it('drops the cached access of every staff member when the branch status changes', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
    staffUserFindManyMock.mockResolvedValue([
      { id: 'staff-1' },
      { id: 'staff-2' },
    ]);
    const branchResult = {
      id: 'branch-1',
      restaurantId: 'restaurant-1',
      name: 'Providencia',
      address: null,
      status: BranchStatus.INACTIVE,
      settings: null,
    };
    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn().mockResolvedValue({ id: 'branch-1' }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(branchResult),
        },
        branchSettings: { upsert: jest.fn() },
      }),
    );

    await service.execute(authUser, 'branch-1', {
      status: BranchStatus.INACTIVE,
    });

    expect(staffUserFindManyMock).toHaveBeenCalledWith({
      where: { restaurantId: 'restaurant-1' },
      select: { id: true },
    });
    expect(invalidateStaffMock).toHaveBeenCalledTimes(2);
    expect(invalidateStaffMock).toHaveBeenCalledWith('staff-1');
    expect(invalidateStaffMock).toHaveBeenCalledWith('staff-2');
  });

  it('keeps the cached access when only the name changes', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn().mockResolvedValue({ id: 'branch-1' }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'branch-1',
            restaurantId: 'restaurant-1',
            name: 'Nueva',
            address: null,
            status: BranchStatus.ACTIVE,
            settings: null,
          }),
        },
        branchSettings: { upsert: jest.fn() },
      }),
    );

    await service.execute(authUser, 'branch-1', { name: 'Nueva' });

    expect(staffUserFindManyMock).not.toHaveBeenCalled();
    expect(invalidateStaffMock).not.toHaveBeenCalled();
  });

  it('only upserts settings when no branch fields are sent', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });

    const branchUpdateMock = jest
      .fn<Promise<{ id: string }>, [unknown]>()
      .mockResolvedValue({ id: 'branch-1' });
    const settingsUpsertMock = jest
      .fn<Promise<{ branchId: string }>, [unknown]>()
      .mockResolvedValue({ branchId: 'branch-1' });
    const branchFindUniqueOrThrowMock = jest
      .fn<Promise<BranchWithSettingsResult>, [unknown]>()
      .mockResolvedValue({
        id: 'branch-1',
        restaurantId: 'restaurant-1',
        name: 'Providencia',
        address: 'Av. Providencia 1234',
        status: BranchStatus.ACTIVE,
        settings: {
          qrOrderingEnabled: true,
          qrPaymentMode: 'prepaid_order',
          splitBillEnabled: true,
          partialDeliveryEnabled: true,
        },
      });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: branchUpdateMock,
          findUniqueOrThrow: branchFindUniqueOrThrowMock,
        },
        branchSettings: {
          upsert: settingsUpsertMock,
        },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      settings: {
        qrPaymentMode: 'prepaid_order',
      },
    });

    expect(branchUpdateMock).not.toHaveBeenCalled();
    expect(settingsUpsertMock).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
      },
      update: {
        qrPaymentMode: 'prepaid_order',
      },
      create: {
        branchId: 'branch-1',
        qrOrderingEnabled: true,
        qrPaymentMode: 'prepaid_order',
        splitBillEnabled: true,
        partialDeliveryEnabled: true,
        autoDeliverAfterMinutes: null,
        tableAssignmentEnabled: false,
        cashierRefundLimit: null,
        refundTipDefault: false,
      },
    });
    expect(result.settings.qrPaymentMode).toBe('prepaid_order');
  });

  it('stores the cashier refund limit and the tip default', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });

    const settingsUpsertMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({
        cashierRefundLimit: new Prisma.Decimal(20000),
        refundTipDefault: true,
      });
    const found = {
      id: 'branch-1',
      restaurantId: 'restaurant-1',
      name: 'Providencia',
      address: null,
      status: BranchStatus.ACTIVE,
      settings: {
        qrOrderingEnabled: true,
        qrPaymentMode: 'prepaid_order',
        splitBillEnabled: true,
        partialDeliveryEnabled: true,
        cashierRefundLimit: new Prisma.Decimal(20000),
        refundTipDefault: true,
      },
    };

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue(found),
        },
        branchSettings: {
          upsert: settingsUpsertMock,
          findUnique: jest.fn().mockResolvedValue({
            cashierRefundLimit: null,
            refundTipDefault: false,
          }),
        },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      settings: { cashierRefundLimit: 20000, refundTipDefault: true },
    });

    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: 'staff-1',
        action: 'BRANCH_REFUND_SETTINGS_CHANGED',
        entityType: 'BranchSettings',
        entityId: 'branch-1',
        before: { cashierRefundLimit: null, refundTipDefault: false },
        after: { cashierRefundLimit: '20000', refundTipDefault: true },
      }),
    );

    expect(settingsUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { cashierRefundLimit: 20000, refundTipDefault: true },
        create: expect.objectContaining({
          cashierRefundLimit: 20000,
          refundTipDefault: true,
        }),
      }),
    );
    expect(result.settings.cashierRefundLimit).toBe('20000');
    expect(result.settings.refundTipDefault).toBe(true);
  });

  it('clears the cashier refund limit with null', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
    const settingsUpsertMock = jest.fn().mockResolvedValue({
      cashierRefundLimit: null,
      refundTipDefault: false,
    });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'branch-1',
            restaurantId: 'restaurant-1',
            name: 'Providencia',
            address: null,
            status: BranchStatus.ACTIVE,
            settings: null,
          }),
        },
        branchSettings: {
          upsert: settingsUpsertMock,
          findUnique: jest.fn().mockResolvedValue({
            cashierRefundLimit: new Prisma.Decimal(5000),
            refundTipDefault: false,
          }),
        },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      settings: { cashierRefundLimit: null },
    });

    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { cashierRefundLimit: '5000', refundTipDefault: false },
        after: { cashierRefundLimit: null, refundTipDefault: false },
      }),
    );

    expect(settingsUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({ update: { cashierRefundLimit: null } }),
    );
    expect(result.settings.cashierRefundLimit).toBeNull();
  });

  it('stores businessDayStartHour and returns it', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
    const settingsUpsertMock = jest
      .fn()
      .mockResolvedValue({ businessDayStartHour: 6 });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'branch-1',
            restaurantId: 'restaurant-1',
            name: 'Providencia',
            address: null,
            status: BranchStatus.ACTIVE,
            settings: { businessDayStartHour: 6 },
          }),
        },
        branchSettings: { upsert: settingsUpsertMock },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      settings: { businessDayStartHour: 6 },
    });

    expect(settingsUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { businessDayStartHour: 6 },
        create: expect.objectContaining({ businessDayStartHour: 6 }),
      }),
    );
    expect(result.settings.businessDayStartHour).toBe(6);
  });

  it('stores requireOpenCashSession, audits it and returns it', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
    const settingsUpsertMock = jest
      .fn()
      .mockResolvedValue({ requireOpenCashSession: true });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'branch-1',
            restaurantId: 'restaurant-1',
            name: 'Providencia',
            address: null,
            status: BranchStatus.ACTIVE,
            settings: {
              qrOrderingEnabled: true,
              qrPaymentMode: 'prepaid_order',
              splitBillEnabled: true,
              partialDeliveryEnabled: true,
              requireOpenCashSession: true,
            },
          }),
        },
        branchSettings: {
          upsert: settingsUpsertMock,
          findUnique: jest
            .fn()
            .mockResolvedValue({ requireOpenCashSession: false }),
        },
      }),
    );

    const result = await service.execute(authUser, 'branch-1', {
      settings: { requireOpenCashSession: true },
    });

    expect(settingsUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { requireOpenCashSession: true },
        create: expect.objectContaining({ requireOpenCashSession: true }),
      }),
    );
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'BRANCH_CASH_SETTINGS_CHANGED',
        before: { requireOpenCashSession: false },
        after: { requireOpenCashSession: true },
      }),
    );
    expect(result.settings.requireOpenCashSession).toBe(true);
  });

  it('does not audit when the refund settings keep their value', async () => {
    getStaffContextMock.mockResolvedValue(adminContext);
    branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });

    transactionMock.mockImplementation((callback) =>
      callback({
        branch: {
          update: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'branch-1',
            restaurantId: 'restaurant-1',
            name: 'Providencia',
            address: null,
            status: BranchStatus.ACTIVE,
            settings: null,
          }),
        },
        branchSettings: {
          upsert: jest.fn().mockResolvedValue({
            cashierRefundLimit: new Prisma.Decimal(5000),
            refundTipDefault: false,
          }),
          findUnique: jest.fn().mockResolvedValue({
            cashierRefundLimit: new Prisma.Decimal(5000),
            refundTipDefault: false,
          }),
        },
      }),
    );

    await service.execute(authUser, 'branch-1', {
      settings: { cashierRefundLimit: 5000 },
    });

    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  describe('suggested tip settings', () => {
    const savedBranch = {
      id: 'branch-1',
      restaurantId: 'restaurant-1',
      name: 'Providencia',
      address: null,
      status: BranchStatus.ACTIVE,
      settings: {
        qrOrderingEnabled: true,
        qrPaymentMode: 'prepaid_order',
        splitBillEnabled: true,
        partialDeliveryEnabled: true,
      },
    };

    function stubTransaction() {
      const settingsUpsertMock = jest
        .fn<Promise<{ branchId: string }>, [unknown]>()
        .mockResolvedValue({ branchId: 'branch-1' });
      const tx = {
        branch: {
          update: jest.fn().mockResolvedValue({ id: 'branch-1' }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(savedBranch),
        },
        branchSettings: { upsert: settingsUpsertMock },
      };
      transactionMock.mockImplementation((callback) => callback(tx));
      return tx;
    }

    it('stores the tip settings, audits them and returns them in the response', async () => {
      getStaffContextMock.mockResolvedValue(adminContext);
      branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
      const tx = stubTransaction();
      tipReadOneMock
        .mockResolvedValueOnce({ tipDefaultPercent: 0, tipPresets: [0, 5, 10] })
        .mockResolvedValueOnce({
          tipDefaultPercent: 10,
          tipPresets: [0, 10, 15],
        });

      const result = await service.execute(authUser, 'branch-1', {
        settings: { tipDefaultPercent: 10, tipPresets: [0, 10, 15] },
      });

      expect(tipEnsureWritableMock).toHaveBeenCalled();
      expect(tipWriteMock).toHaveBeenCalledWith(tx, 'branch-1', {
        tipDefaultPercent: 10,
        tipPresets: [0, 10, 15],
      });
      expect(auditRecordMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'BRANCH_TIP_SETTINGS_CHANGED',
          before: { tipDefaultPercent: 0, tipPresets: [0, 5, 10] },
          after: { tipDefaultPercent: 10, tipPresets: [0, 10, 15] },
        }),
      );
      expect(result.settings).toMatchObject({
        tipDefaultPercent: 10,
        tipPresets: [0, 10, 15],
      });
    });

    it('refuses to change the tip settings while the columns are missing', async () => {
      getStaffContextMock.mockResolvedValue(adminContext);
      branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
      tipEnsureWritableMock.mockRejectedValue(
        new ServiceUnavailableException({ code: 'TIP_CONFIG_UNAVAILABLE' }),
      );

      await expect(
        service.execute(authUser, 'branch-1', {
          settings: { tipPresets: [0, 10] },
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('does not touch the tip columns when the patch has no tip field', async () => {
      getStaffContextMock.mockResolvedValue(adminContext);
      branchFindFirstMock.mockResolvedValue({ id: 'branch-1' });
      stubTransaction();

      await service.execute(authUser, 'branch-1', {
        settings: { qrOrderingEnabled: false },
      });

      expect(tipEnsureWritableMock).not.toHaveBeenCalled();
      expect(tipWriteMock).not.toHaveBeenCalled();
    });
  });
});
