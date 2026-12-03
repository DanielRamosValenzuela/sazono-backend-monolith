import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BillStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { lockBill } from '../../billing/application/lock-bill';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { ORDER_CREATED_EVENT } from '../domain/order-events';
import { CreateWaiterOrderService } from './create-waiter-order.service';
import type { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { enqueueStationTicketPrintsAfterCommit } from '../../printing/application/enqueue-station-ticket-print';

jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (
      tx: { bill: { findUniqueOrThrow: (args: unknown) => unknown } },
      id: string,
    ) => tx.bill.findUniqueOrThrow({ where: { id } }),
  ),
}));
jest.mock('../../printing/application/enqueue-station-ticket-print', () => ({
  enqueueStationTicketPrintsAfterCommit: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        new (jest.requireActual<{ Prisma: typeof Prisma }>(
          '@prisma/client',
        ).Prisma.Decimal)(0),
      ),
    ),
}));

describe('CreateWaiterOrderService', () => {
  const tableSessionFindUniqueMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const tableSessionFindUniqueOrThrowMock = jest.fn();
  const prisma = {
    tableSession: {
      findUnique: tableSessionFindUniqueMock,
    },
    order: {
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const resolveMock = jest.fn();
  const orderableMenuItemResolverService = {
    resolve: resolveMock,
  } as unknown as OrderableMenuItemResolverService;

  const emitMock = jest.fn();
  const eventEmitter = {
    emit: emitMock,
  } as unknown as EventEmitter2;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: CreateWaiterOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    tableSessionFindUniqueOrThrowMock.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: { status: BillStatus.OPEN },
    });
    service = new CreateWaiterOrderService(
      prisma,
      BranchAccessService,
      orderableMenuItemResolverService,
      eventEmitter,
    );
  });

  it('creates a postpaid routed order, charges the bill and creates station tickets', async () => {
    tableSessionFindUniqueMock.mockResolvedValue({
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: {
        id: 'bill-1',
        tableSessionId: 'session-1',
        subtotalAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(0),
        remainingAmount: new Prisma.Decimal(0),
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    resolveMock.mockResolvedValue([
      {
        menuItemId: 'menu-item-1',
        name: 'Pisco Sour',
        price: new Prisma.Decimal(5900),
        menuCategoryId: 'category-bar',
        categoryPath: ['Bar'],
        preparationStationId: 'station-bar',
        quantity: 2,
        notes: null,
        modifiers: [],
      },
      {
        menuItemId: 'menu-item-2',
        name: 'Lomo saltado',
        price: new Prisma.Decimal(11900),
        menuCategoryId: 'category-fondos',
        categoryPath: ['Cocina', 'Fondos'],
        preparationStationId: 'station-kitchen',
        quantity: 1,
        notes: 'Sin cebolla.',
        modifiers: [],
      },
    ]);

    const orderCreateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({
        id: 'order-1',
        branchId: 'branch-1',
      });
    const orderItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const orderItemModifierCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 0 });
    const billItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const billUpdateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({});
    const stationTicketCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const stationTicketItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const tableSessionUpdateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 0 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: { create: orderCreateMock },
          orderItem: { createMany: orderItemCreateManyMock },
          orderItemModifier: { createMany: orderItemModifierCreateManyMock },
          billItem: { createMany: billItemCreateManyMock },
          bill: {
            update: billUpdateMock,
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: 'bill-1',
              tableSessionId: 'session-1',
              subtotalAmount: new Prisma.Decimal(0),
              tipAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(0),
              remainingAmount: new Prisma.Decimal(0),
            }),
          },
          stationTicket: { createMany: stationTicketCreateManyMock },
          stationTicketItem: { createMany: stationTicketItemCreateManyMock },
          tableSession: {
            updateMany: tableSessionUpdateManyMock,
            findUniqueOrThrow: tableSessionFindUniqueOrThrowMock,
          },
        }),
    );

    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      tableSessionId: 'session-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      source: 'WAITER',
      paymentPolicy: PaymentPolicy.POSTPAID,
      status: OrderStatus.ROUTED,
      notes: null,
      submittedAt: new Date('2026-07-07T12:00:00.000Z'),
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [],
      stationTickets: [],
    });

    const result = await service.execute(authUser, {
      tableSessionId: 'session-1',
      items: [
        { menuItemId: 'menu-item-1', quantity: 2 },
        { menuItemId: 'menu-item-2', quantity: 1, notes: 'Sin cebolla.' },
      ],
    });

    expect(result.status).toBe(OrderStatus.ROUTED);
    expect(result.paymentPolicy).toBe(PaymentPolicy.POSTPAID);

    const orderCreateArgs = orderCreateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(orderCreateArgs.data).toMatchObject({
      status: OrderStatus.ROUTED,
      paymentPolicy: PaymentPolicy.POSTPAID,
      createdByStaffUserId: 'staff-1',
    });
    const billUpdateArgs = billUpdateMock.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(billUpdateArgs.where).toEqual({ id: 'bill-1' });
    expect(billUpdateArgs.data).toMatchObject({
      status: BillStatus.OPEN,
      subtotalAmount: new Prisma.Decimal(23700),
      totalAmount: new Prisma.Decimal(23700),
      remainingAmount: new Prisma.Decimal(23700),
    });
    expect(orderItemCreateManyMock).toHaveBeenCalledTimes(1);
    const itemRows = (
      orderItemCreateManyMock.mock.calls[0][0] as {
        data: Array<{ id: string; menuItemId: string; createdAt: Date }>;
      }
    ).data;
    expect(itemRows.map((row) => row.menuItemId)).toEqual([
      'menu-item-1',
      'menu-item-2',
    ]);
    expect(itemRows[1].createdAt.getTime()).toBeGreaterThan(
      itemRows[0].createdAt.getTime(),
    );
    expect(orderItemModifierCreateManyMock).not.toHaveBeenCalled();
    expect(billItemCreateManyMock.mock.calls[0][0]).toMatchObject({
      data: [
        { orderItemId: itemRows[0].id, quantity: 2 },
        { orderItemId: itemRows[1].id, quantity: 1 },
      ],
    });
    expect(stationTicketCreateManyMock).toHaveBeenCalledTimes(1);
    expect(stationTicketItemCreateManyMock).toHaveBeenCalledTimes(1);
    const ticketRows = (
      stationTicketCreateManyMock.mock.calls[0][0] as {
        data: Array<{ id: string; preparationStationId: string }>;
      }
    ).data;
    expect(ticketRows.map((row) => row.preparationStationId)).toEqual([
      'station-bar',
      'station-kitchen',
    ]);
    expect(enqueueStationTicketPrintsAfterCommit).toHaveBeenCalledTimes(1);
    expect(enqueueStationTicketPrintsAfterCommit).toHaveBeenCalledWith(
      prisma,
      ticketRows.map((row) => row.id),
    );
    expect(reconcileBillSplit).toHaveBeenCalledWith(
      expect.anything(),
      'bill-1',
    );
    expect(emitMock).toHaveBeenCalledWith(ORDER_CREATED_EVENT, {
      orderId: 'order-1',
      branchId: 'branch-1',
    });
  });

  it('snapshots selected modifiers and includes their price delta in priceSnapshot', async () => {
    tableSessionFindUniqueMock.mockResolvedValue({
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: {
        id: 'bill-1',
        tableSessionId: 'session-1',
        subtotalAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(0),
        remainingAmount: new Prisma.Decimal(0),
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    resolveMock.mockResolvedValue([
      {
        menuItemId: 'menu-item-1',
        name: 'Lomo saltado',
        price: new Prisma.Decimal(13400),
        menuCategoryId: 'category-latte',
        categoryPath: ['Cafe', 'Bebidas Calientes', 'Latte'],
        preparationStationId: 'station-kitchen',
        quantity: 1,
        notes: null,
        modifiers: [
          {
            modifierOptionId: 'option-1',
            parentModifierOptionId: null,
            depth: 1,
            path: ['Papas fritas'],
            name: 'Papas fritas',
            priceDelta: new Prisma.Decimal(1500),
          },
          {
            modifierOptionId: 'option-2',
            parentModifierOptionId: 'option-1',
            depth: 2,
            path: ['Papas fritas', 'Duquesa'],
            name: 'Duquesa',
            priceDelta: new Prisma.Decimal(800),
          },
        ],
      },
    ]);

    const orderCreateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ id: 'order-1', branchId: 'branch-1' });
    const orderItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 1 });
    const orderItemModifierCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const billItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 1 });
    const billUpdateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({});
    const stationTicketCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const stationTicketItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 2 });
    const tableSessionUpdateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 0 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: { create: orderCreateMock },
          orderItem: { createMany: orderItemCreateManyMock },
          orderItemModifier: { createMany: orderItemModifierCreateManyMock },
          billItem: { createMany: billItemCreateManyMock },
          bill: {
            update: billUpdateMock,
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: 'bill-1',
              tableSessionId: 'session-1',
              subtotalAmount: new Prisma.Decimal(0),
              tipAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(0),
              remainingAmount: new Prisma.Decimal(0),
            }),
          },
          stationTicket: { createMany: stationTicketCreateManyMock },
          stationTicketItem: { createMany: stationTicketItemCreateManyMock },
          tableSession: {
            updateMany: tableSessionUpdateManyMock,
            findUniqueOrThrow: tableSessionFindUniqueOrThrowMock,
          },
        }),
    );

    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      tableSessionId: 'session-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      source: 'WAITER',
      paymentPolicy: PaymentPolicy.POSTPAID,
      status: OrderStatus.ROUTED,
      notes: null,
      submittedAt: new Date('2026-07-07T12:00:00.000Z'),
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [],
      stationTickets: [],
    });

    await service.execute(authUser, {
      tableSessionId: 'session-1',
      items: [
        {
          menuItemId: 'menu-item-1',
          quantity: 1,
          modifierOptionIds: ['option-1'],
        },
      ],
    });

    const itemRows = (
      orderItemCreateManyMock.mock.calls[0][0] as {
        data: Array<{
          id: string;
          menuCategoryId: string;
          categoryPathSnapshot: string[];
          priceSnapshot: Prisma.Decimal;
        }>;
      }
    ).data;
    expect(itemRows).toHaveLength(1);
    expect(itemRows[0].menuCategoryId).toBe('category-latte');
    expect(itemRows[0].categoryPathSnapshot).toEqual([
      'Cafe',
      'Bebidas Calientes',
      'Latte',
    ]);
    expect(itemRows[0].priceSnapshot).toEqual(new Prisma.Decimal(13400));
    expect(orderItemModifierCreateManyMock).toHaveBeenCalledTimes(1);
    const rows = (
      orderItemModifierCreateManyMock.mock.calls[0][0] as {
        data: Array<Record<string, unknown>>;
      }
    ).data;
    expect(rows).toEqual([
      {
        id: expect.any(String),
        orderItemId: itemRows[0].id,
        modifierOptionId: 'option-1',
        parentOrderItemModifierId: null,
        depth: 1,
        pathSnapshot: ['Papas fritas'],
        nameSnapshot: 'Papas fritas',
        priceDeltaSnapshot: new Prisma.Decimal(1500),
        createdAt: expect.any(Date),
      },
      {
        id: expect.any(String),
        orderItemId: itemRows[0].id,
        modifierOptionId: 'option-2',
        parentOrderItemModifierId: rows[0].id,
        depth: 2,
        pathSnapshot: ['Papas fritas', 'Duquesa'],
        nameSnapshot: 'Duquesa',
        priceDeltaSnapshot: new Prisma.Decimal(800),
        createdAt: expect.any(Date),
      },
    ]);
  });

  describe('with an active session', () => {
    beforeEach(() => {
      tableSessionFindUniqueMock.mockResolvedValue({
        id: 'session-1',
        branchId: 'branch-1',
        status: TableSessionStatus.OPEN,
        bill: null,
      });
    });

    it('reports the missing branch role even when an item is not orderable', async () => {
      ensureAccessMock.mockRejectedValue(new ForbiddenException());
      resolveMock.mockRejectedValue(new BadRequestException('item'));

      await expect(
        service.execute(authUser, {
          tableSessionId: 'session-1',
          items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('does not queue prints nor emit the event when the transaction fails', async () => {
      ensureAccessMock.mockResolvedValue({ staffUserId: 'staff-1' });
      resolveMock.mockResolvedValue([]);
      transactionMock.mockRejectedValue(new Error('boom'));

      await expect(
        service.execute(authUser, {
          tableSessionId: 'session-1',
          items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
        }),
      ).rejects.toThrow('boom');

      expect(enqueueStationTicketPrintsAfterCommit).not.toHaveBeenCalled();
      expect(emitMock).not.toHaveBeenCalled();
    });
  });

  it('rejects orders over a session that is not active', async () => {
    tableSessionFindUniqueMock.mockResolvedValue({
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.CLOSED,
      bill: null,
    });

    await expect(
      service.execute(authUser, {
        tableSessionId: 'session-1',
        items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(transactionMock).not.toHaveBeenCalled();
  });

  describe('lock ordering and in-transaction guards', () => {
    const sessionSnapshot = {
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: {
        id: 'bill-1',
        tableSessionId: 'session-1',
        subtotalAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(0),
        remainingAmount: new Prisma.Decimal(0),
      },
    };
    const orderCreateMock = jest.fn();

    beforeEach(() => {
      tableSessionFindUniqueMock.mockResolvedValue(sessionSnapshot);
      ensureAccessMock.mockResolvedValue({
        staffUserId: 'staff-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        roles: ['WAITER'],
      });
      resolveMock.mockResolvedValue([
        {
          menuItemId: 'menu-item-1',
          name: 'Pisco Sour',
          price: new Prisma.Decimal(5900),
          menuCategoryId: 'category-bar',
          categoryPath: ['Bar'],
          preparationStationId: 'station-bar',
          quantity: 1,
          notes: null,
          modifiers: [],
        },
      ]);
      orderCreateMock.mockRejectedValue(new Error('stop after order.create'));
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            order: { create: orderCreateMock },
            tableSession: {
              findUniqueOrThrow: tableSessionFindUniqueOrThrowMock,
            },
          }),
      );
    });

    const submit = () =>
      service.execute(authUser, {
        tableSessionId: 'session-1',
        items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
      });

    it('locks the bill before inserting the order', async () => {
      await expect(submit()).rejects.toThrow('stop after order.create');

      expect(lockBill).toHaveBeenCalledWith(expect.anything(), 'bill-1');
      expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
        orderCreateMock.mock.invocationCallOrder[0],
      );
    });

    it('rejects with TABLE_SESSION_NOT_ACTIVE when the table closed while the lock was awaited', async () => {
      tableSessionFindUniqueOrThrowMock.mockResolvedValue({
        status: TableSessionStatus.CLOSED,
        bill: { status: BillStatus.PAID },
      });

      const error = await submit().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'TABLE_SESSION_NOT_ACTIVE',
      });
      expect(orderCreateMock).not.toHaveBeenCalled();
    });

    it('rejects when the bill got paid between the snapshot and the lock', async () => {
      tableSessionFindUniqueOrThrowMock.mockResolvedValue({
        status: TableSessionStatus.PAYMENT_COMPLETED,
        bill: { status: BillStatus.PAID },
      });

      await expect(submit()).rejects.toBeInstanceOf(BadRequestException);
      expect(orderCreateMock).not.toHaveBeenCalled();
    });

    it('maps a Postgres deadlock to 409 BILL_BUSY', async () => {
      orderCreateMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Raw query failed. Code: `40P01`. Message: `deadlock detected`',
          { code: 'P2010', clientVersion: 'test' },
        ),
      );

      const error = await submit().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'BILL_BUSY',
      });
    });
  });
});
