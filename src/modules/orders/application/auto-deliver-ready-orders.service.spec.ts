import { OrderItemStatus, OrderStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { AutoDeliverReadyOrdersService } from './auto-deliver-ready-orders.service';

describe('AutoDeliverReadyOrdersService', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  const minutesAgo = (minutes: number) =>
    new Date(now.getTime() - minutes * 60_000);
  const orderFindManyMock = jest.fn();
  const orderUpdateManyMock = jest.fn();
  const itemUpdateManyMock = jest.fn();
  const recordMock = jest.fn();
  const tx = {
    order: { updateMany: orderUpdateManyMock },
    orderItem: { updateMany: itemUpdateManyMock },
  };
  const service = new AutoDeliverReadyOrdersService(
    {
      order: { findMany: orderFindManyMock },
      $transaction: (callback: (client: unknown) => Promise<unknown>) =>
        callback(tx),
    } as unknown as PrismaService,
    { record: recordMock } as unknown as AuditService,
  );
  const readyOrder = (
    id: string,
    minutes: number,
    completedMinutesAgo: number | null,
  ) => ({
    id,
    branchId: 'branch-1',
    branch: {
      restaurantId: 'restaurant-1',
      settings: { autoDeliverAfterMinutes: minutes },
    },
    stationTickets: [
      {
        completedAt:
          completedMinutesAgo === null ? null : minutesAgo(completedMinutesAgo),
      },
    ],
  });

  beforeEach(() => {
    jest.clearAllMocks();
    orderUpdateManyMock.mockResolvedValue({ count: 1 });
    itemUpdateManyMock.mockResolvedValue({ count: 2 });
  });

  it('only queries non-counter READY orders of branches with auto delivery on', async () => {
    orderFindManyMock.mockResolvedValue([]);

    await expect(service.execute(now)).resolves.toBe(0);

    expect(orderFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: OrderStatus.READY,
          tableSession: expect.objectContaining({ isCounter: false }),
          branch: { settings: { autoDeliverAfterMinutes: { not: null } } },
        }),
      }),
    );
    expect(orderUpdateManyMock).not.toHaveBeenCalled();
  });

  it('delivers only orders past their branch delay and audits each one', async () => {
    orderFindManyMock.mockResolvedValue([
      readyOrder('o-due', 5, 10),
      readyOrder('o-fresh', 5, 2),
      readyOrder('o-open-ticket', 5, null),
    ]);

    await expect(service.execute(now)).resolves.toBe(1);

    expect(orderUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(orderUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'o-due', status: OrderStatus.READY },
      data: { status: OrderStatus.DELIVERED },
    });
    expect(itemUpdateManyMock).toHaveBeenCalledWith({
      where: {
        orderId: 'o-due',
        status: { not: OrderItemStatus.CANCELLED },
      },
      data: { status: OrderItemStatus.DELIVERED },
    });
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: null,
        actorRole: null,
        action: 'ORDER_AUTO_DELIVERED',
        entityType: 'Order',
        entityId: 'o-due',
      }),
    );
  });

  it('skips orders that someone else already moved out of READY', async () => {
    orderFindManyMock.mockResolvedValue([readyOrder('o-raced', 5, 10)]);
    orderUpdateManyMock.mockResolvedValue({ count: 0 });

    await expect(service.execute(now)).resolves.toBe(0);

    expect(itemUpdateManyMock).not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
  });
});
