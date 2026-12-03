import { OrderItemStatus, OrderStatus, Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ListBranchReadySummaryService } from './list-branch-ready-summary.service';

describe('ListBranchReadySummaryService', () => {
  const settingsMock = jest.fn();
  const orderFindManyMock = jest.fn();
  const orderUpdateManyMock = jest.fn();
  const itemUpdateManyMock = jest.fn();
  const transactionMock = jest.fn();
  const service = new ListBranchReadySummaryService(
    {
      branchSettings: { findUnique: settingsMock },
      order: { findMany: orderFindManyMock, updateMany: orderUpdateManyMock },
      orderItem: { updateMany: itemUpdateManyMock },
      $transaction: transactionMock,
    } as unknown as PrismaService,
    {
      ensureAccess: jest.fn().mockResolvedValue({ roles: [Role.WAITER] }),
    } as unknown as BranchAccessService,
    {
      find: async () => {
        const settings = (await settingsMock()) as {
          autoDeliverAfterMinutes: number | null;
          tableAssignmentEnabled: boolean;
          partialDeliveryEnabled?: boolean;
        } | null;

        return {
          autoDeliverAfterMinutes: settings?.autoDeliverAfterMinutes ?? null,
          tableAssignmentEnabled: settings?.tableAssignmentEnabled ?? false,
          partialDeliveryEnabled: settings?.partialDeliveryEnabled ?? true,
        };
      },
    } as unknown as BranchFloorSettingsService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const longAgo = new Date(Date.now() - 3_600_000);
  const readyOrder = (
    id: string,
    sessionId: string,
    session: Record<string, unknown>,
    completedAt: Date = longAgo,
    status: OrderStatus = OrderStatus.READY,
  ) => ({
    id,
    status,
    tableSessionId: sessionId,
    tableSession: {
      tableId: 'table-1',
      openedByStaffUserId: 'staff-1',
      assignedStaffUserId: null,
      isCounter: false,
      ticketNumber: null,
      customerLabel: null,
      table: { code: 'M01' },
      ...session,
    },
    stationTickets: [{ completedAt }],
  });
  const counterSession = {
    isCounter: true,
    ticketNumber: 12,
    customerLabel: 'Ana',
    table: { code: 'MOSTRADOR' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    settingsMock.mockResolvedValue({
      autoDeliverAfterMinutes: 5,
      tableAssignmentEnabled: false,
      partialDeliveryEnabled: true,
    });
  });

  it('is read-only: hides table orders past the auto-deliver delay without writing and never hides counter orders', async () => {
    orderFindManyMock.mockResolvedValue([
      readyOrder('o-table', 's-table', {}),
      readyOrder('o-counter-1', 's-counter', counterSession),
      readyOrder('o-counter-2', 's-counter', counterSession),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(transactionMock).not.toHaveBeenCalled();
    expect(orderUpdateManyMock).not.toHaveBeenCalled();
    expect(itemUpdateManyMock).not.toHaveBeenCalled();
    expect(result).toEqual([
      {
        tableSessionId: 's-counter',
        tableId: 'table-1',
        tableCode: 'MOSTRADOR',
        isCounter: true,
        ticketNumber: 12,
        customerLabel: 'Ana',
        openedByStaffUserId: 'staff-1',
        assignedStaffUserId: null,
        readyUndeliveredCount: 2,
      },
    ]);
  });

  it('keeps recently ready table orders and counts them per session', async () => {
    orderFindManyMock.mockResolvedValue([
      readyOrder('o-1', 's-1', {}, new Date()),
      readyOrder('o-2', 's-1', {}, new Date()),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      tableSessionId: 's-1',
      tableCode: 'M01',
      readyUndeliveredCount: 2,
    });
  });

  it('keeps every ready order when auto delivery is off and hides the assignee unless assignment is enabled', async () => {
    settingsMock.mockResolvedValue({
      autoDeliverAfterMinutes: null,
      tableAssignmentEnabled: false,
    });
    orderFindManyMock.mockResolvedValue([
      readyOrder('o-1', 's-1', { assignedStaffUserId: 'staff-9' }),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(result).toHaveLength(1);
    expect(result[0].assignedStaffUserId).toBeNull();
  });

  it('reads settings and ready orders in parallel', async () => {
    let releaseSettings: (value: unknown) => void = () => undefined;
    settingsMock.mockReturnValue(
      new Promise((resolve) => {
        releaseSettings = resolve;
      }),
    );
    orderFindManyMock.mockResolvedValue([]);

    const pending = service.execute(authUser, { branchId: 'branch-1' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(orderFindManyMock).toHaveBeenCalledTimes(1);

    releaseSettings(null);
    await expect(pending).resolves.toEqual([]);
  });

  it('also lists partially ready orders with a ready item when partial delivery is on, without auto-delivering them', async () => {
    orderFindManyMock.mockResolvedValue([
      readyOrder(
        'o-partial',
        's-partial',
        {},
        longAgo,
        OrderStatus.PARTIALLY_READY,
      ),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(orderFindManyMock.mock.calls[0][0].where.OR).toEqual([
      { status: OrderStatus.READY },
      {
        status: OrderStatus.PARTIALLY_READY,
        orderItems: { some: { status: OrderItemStatus.READY } },
      },
    ]);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(result).toEqual([
      expect.objectContaining({
        tableSessionId: 's-partial',
        tableCode: 'M01',
        readyUndeliveredCount: 1,
      }),
    ]);
  });

  it('hides partially ready orders when partial delivery is off', async () => {
    settingsMock.mockResolvedValue({
      autoDeliverAfterMinutes: null,
      tableAssignmentEnabled: false,
      partialDeliveryEnabled: false,
    });
    orderFindManyMock.mockResolvedValue([
      readyOrder(
        'o-partial',
        's-partial',
        {},
        longAgo,
        OrderStatus.PARTIALLY_READY,
      ),
      readyOrder('o-ready', 's-ready', {}),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(result.map((item) => item.tableSessionId)).toEqual(['s-ready']);
  });
});
