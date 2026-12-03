import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  StationTicketStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeliverOrderService } from './deliver-order.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';

describe('DeliverOrderService', () => {
  const orderFindUniqueMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const orderUpdateMock = jest.fn();
  const orderItemUpdateManyMock = jest.fn();
  const branchSettingsFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    order: {
      findUnique: orderFindUniqueMock,
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
      update: orderUpdateMock,
    },
    orderItem: {
      updateMany: orderItemUpdateManyMock,
    },
    branchSettings: { findUnique: branchSettingsFindUniqueMock },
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

  const orderRow = (status: OrderStatus) => ({
    id: 'order-1',
    branchId: 'branch-1',
    status,
  });

  const mappedOrder = (status: OrderStatus) => ({
    id: 'order-1',
    tableSessionId: 'session-1',
    billId: 'bill-1',
    branchId: 'branch-1',
    source: 'WAITER',
    paymentPolicy: 'POSTPAID',
    status,
    notes: null,
    submittedAt: null,
    createdAt: new Date('2026-07-07T12:00:00.000Z'),
    orderItems: [],
    stationTickets: [],
  });

  beforeEach(() => {
    jest.resetAllMocks();
    service = new DeliverOrderService(prisma, BranchAccessService);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    branchSettingsFindUniqueMock.mockResolvedValue({
      partialDeliveryEnabled: true,
    });
  });

  it('marks a ready order as delivered with a compare-and-set claim on the order row', async () => {
    orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.READY));
    const tx = {
      order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    orderFindUniqueOrThrowMock.mockResolvedValue(
      mappedOrder(OrderStatus.DELIVERED),
    );

    const result = await service.execute(authUser, 'order-1');

    expect(result.status).toBe(OrderStatus.DELIVERED);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', status: OrderStatus.READY },
      data: { status: OrderStatus.DELIVERED },
    });
    expect(tx.orderItem.updateMany).toHaveBeenCalledTimes(1);
    expect(orderFindUniqueOrThrowMock.mock.calls[0][0]).toMatchObject({
      relationLoadStrategy: 'join',
    });
  });

  it('answers 409 and leaves the items alone when the order was cancelled after the read', async () => {
    orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.READY));
    const tx = {
      order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      orderItem: { updateMany: jest.fn() },
    };
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );

    await expect(service.execute(authUser, 'order-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    expect(orderFindUniqueOrThrowMock).not.toHaveBeenCalled();
  });

  it('lets BAR deliver orders', async () => {
    orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.IN_PREPARATION));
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
    orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.IN_PREPARATION));

    await expect(service.execute(authUser, 'order-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('keeps rejecting a partially ready order when no tickets are given', async () => {
    orderFindUniqueMock.mockResolvedValue(
      orderRow(OrderStatus.PARTIALLY_READY),
    );

    await expect(
      service.execute(authUser, 'order-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('answers a repeated delivery with the delivered order and writes nothing', async () => {
    orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.DELIVERED));
    orderFindUniqueOrThrowMock.mockResolvedValue(
      mappedOrder(OrderStatus.DELIVERED),
    );

    const result = await service.execute(authUser, 'order-1');

    expect(result.status).toBe(OrderStatus.DELIVERED);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  describe('delivering ready stations only', () => {
    const arrange = (options: {
      orderStatus?: OrderStatus;
      lockedStatus?: OrderStatus;
      tickets?: Array<{
        id: string;
        status: StationTicketStatus;
        items: string[];
      }>;
      undelivered?: number;
    }) => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(options.orderStatus ?? OrderStatus.PARTIALLY_READY),
      );

      const tx = {
        order: {
          update: jest.fn().mockResolvedValue({
            status: options.lockedStatus ?? OrderStatus.PARTIALLY_READY,
          }),
        },
        stationTicket: {
          findMany: jest.fn().mockResolvedValue(
            (
              options.tickets ?? [
                {
                  id: 'ticket-bar',
                  status: StationTicketStatus.READY,
                  items: ['item-1'],
                },
              ]
            ).map((ticket) => ({
              id: ticket.id,
              status: ticket.status,
              stationTicketItems: ticket.items.map((orderItemId) => ({
                orderItemId,
              })),
            })),
          ),
        },
        stationTicketItem: { updateMany: jest.fn().mockResolvedValue({}) },
        orderItem: {
          updateMany: jest.fn().mockResolvedValue({}),
          count: jest.fn().mockResolvedValue(options.undelivered ?? 1),
        },
      };

      transactionMock.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      orderFindUniqueOrThrowMock.mockResolvedValue(
        mappedOrder(OrderStatus.PARTIALLY_READY),
      );

      return tx;
    };

    it('delivers only the items of the given ready tickets and leaves the order partially ready', async () => {
      const tx = arrange({});

      const result = await service.execute(authUser, 'order-1', {
        stationTicketIds: ['ticket-bar'],
      });

      expect(result.status).toBe(OrderStatus.PARTIALLY_READY);
      expect(tx.stationTicketItem.updateMany).toHaveBeenCalledWith({
        where: {
          stationTicketId: { in: ['ticket-bar'] },
          status: OrderItemStatus.READY,
        },
        data: { status: OrderItemStatus.DELIVERED },
      });
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['item-1'] }, status: OrderItemStatus.READY },
        data: { status: OrderItemStatus.DELIVERED },
      });
      expect(tx.order.update).toHaveBeenCalledTimes(1);
      expect(tx.order.update.mock.calls[0][0].data).not.toHaveProperty(
        'status',
      );
    });

    it('marks the order delivered once nothing is left to hand over', async () => {
      const tx = arrange({
        orderStatus: OrderStatus.READY,
        lockedStatus: OrderStatus.READY,
        undelivered: 0,
      });

      await service.execute(authUser, 'order-1', {
        stationTicketIds: ['ticket-bar'],
      });

      expect(tx.order.update).toHaveBeenLastCalledWith({
        where: { id: 'order-1' },
        data: { status: OrderStatus.DELIVERED },
      });
    });

    it('rejects a ticket that is not ready yet', async () => {
      const tx = arrange({
        tickets: [
          {
            id: 'ticket-bar',
            status: StationTicketStatus.IN_PROGRESS,
            items: ['item-1'],
          },
        ],
      });

      await expect(
        service.execute(authUser, 'order-1', {
          stationTicketIds: ['ticket-bar'],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('rejects a ticket id that belongs to another order', async () => {
      const tx = arrange({});

      await expect(
        service.execute(authUser, 'order-1', {
          stationTicketIds: ['ticket-bar', 'ticket-elsewhere'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('rejects ticket ids when the branch has partial delivery off', async () => {
      branchSettingsFindUniqueMock.mockResolvedValue({
        partialDeliveryEnabled: false,
      });
      arrange({});

      await expect(
        service.execute(authUser, 'order-1', {
          stationTicketIds: ['ticket-bar'],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('rejects ticket ids while no station is ready yet', async () => {
      arrange({ orderStatus: OrderStatus.IN_PREPARATION });

      await expect(
        service.execute(authUser, 'order-1', {
          stationTicketIds: ['ticket-bar'],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('does nothing when the order was fully delivered meanwhile', async () => {
      const tx = arrange({ lockedStatus: OrderStatus.DELIVERED });

      await service.execute(authUser, 'order-1', {
        stationTicketIds: ['ticket-bar'],
      });

      expect(tx.stationTicket.findMany).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });
  });
});
