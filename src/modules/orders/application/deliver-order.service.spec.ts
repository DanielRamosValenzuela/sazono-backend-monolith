import { ConflictException } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeliverOrderService } from './deliver-order.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';

describe('DeliverOrderService', () => {
  const orderFindUniqueMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const orderUpdateManyMock = jest.fn();
  const orderItemUpdateManyMock = jest.fn();
  const prisma = {
    order: {
      findUnique: orderFindUniqueMock,
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
      updateMany: orderUpdateManyMock,
    },
    orderItem: {
      updateMany: orderItemUpdateManyMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: DeliverOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeliverOrderService(prisma, BranchAccessService);
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: { updateMany: orderUpdateManyMock },
          orderItem: { updateMany: orderItemUpdateManyMock },
        }),
    );
    orderUpdateManyMock.mockResolvedValue({ count: 1 });
    orderItemUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it('marks a ready order as delivered', async () => {
    orderFindUniqueMock.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-1',
      status: OrderStatus.READY,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      tableSessionId: 'session-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      source: 'WAITER',
      paymentPolicy: 'POSTPAID',
      status: OrderStatus.DELIVERED,
      notes: null,
      submittedAt: null,
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [],
      stationTickets: [],
    });

    const result = await service.execute(authUser, 'order-1');

    expect(result.status).toBe(OrderStatus.DELIVERED);
    expect(orderUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'order-1', status: OrderStatus.READY },
      data: { status: OrderStatus.DELIVERED },
    });
  });

  it('answers 409 and leaves the items alone when the order was cancelled after the read', async () => {
    orderFindUniqueMock.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-1',
      status: OrderStatus.READY,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    orderUpdateManyMock.mockResolvedValue({ count: 0 });

    await expect(service.execute(authUser, 'order-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(orderItemUpdateManyMock).not.toHaveBeenCalled();
    expect(orderFindUniqueOrThrowMock).not.toHaveBeenCalled();
  });

  it('answers 200 with the delivered order when it is already delivered', async () => {
    orderFindUniqueMock.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-1',
      status: OrderStatus.DELIVERED,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      tableSessionId: 'session-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      source: 'WAITER',
      paymentPolicy: 'POSTPAID',
      status: OrderStatus.DELIVERED,
      notes: null,
      submittedAt: null,
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [],
      stationTickets: [],
    });

    const result = await service.execute(authUser, 'order-1');

    expect(result.status).toBe(OrderStatus.DELIVERED);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('lets BAR deliver orders', async () => {
    orderFindUniqueMock.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-1',
      status: OrderStatus.IN_PREPARATION,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['BAR'],
    });

    await expect(service.execute(authUser, 'order-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(ensureAccessMock.mock.calls[0][2]).toContain('BAR');
  });

  it('rejects delivery when the order is not ready', async () => {
    orderFindUniqueMock.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-1',
      status: OrderStatus.IN_PREPARATION,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });

    await expect(service.execute(authUser, 'order-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
