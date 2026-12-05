import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  StationTicketStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import { CancelOrderService } from './cancel-order.service';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';

const lockBillContextMock = jest.fn();

jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (...args: unknown[]): unknown =>
    lockBillContextMock(...args),
}));
jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../printing/application/void-station-ticket-print', () => ({
  voidStationTicketPrint: jest.fn().mockResolvedValue(undefined),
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

const decimal = (value: number) => new Prisma.Decimal(value);

describe('CancelOrderService', () => {
  const orderFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    order: {
      findUnique: orderFindUniqueMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const emitMock = jest.fn();
  const eventEmitter = { emit: emitMock } as unknown as EventEmitter2;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const txMocks = {
    orderUpdateMany: jest.fn(),
    orderFindUniqueOrThrow: jest.fn(),
    orderItemUpdateMany: jest.fn(),
    billItemFindMany: jest.fn(),
    billItemUpdateMany: jest.fn(),
    billUpdate: jest.fn(),
    executeRaw: jest.fn(),
  };

  const useTx = () => {
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: {
            updateMany: txMocks.orderUpdateMany,
            findUniqueOrThrow: txMocks.orderFindUniqueOrThrow,
          },
          orderItem: { updateMany: txMocks.orderItemUpdateMany },
          billItem: {
            findMany: txMocks.billItemFindMany,
            updateMany: txMocks.billItemUpdateMany,
          },
          bill: { update: txMocks.billUpdate },
          $executeRaw: txMocks.executeRaw,
        }),
    );
  };

  const asRole = (role: string) =>
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [role],
    });

  const orderRow = (
    status: OrderStatus,
    paymentPolicy: PaymentPolicy = PaymentPolicy.POSTPAID,
  ) => ({
    id: 'order-1',
    tableSessionId: 'session-1',
    branchId: 'branch-1',
    source: 'WAITER',
    status,
    paymentPolicy,
    billId: 'bill-1',
    notes: null,
    submittedAt: new Date('2026-07-08T12:00:00.000Z'),
    createdAt: new Date('2026-07-08T12:00:00.000Z'),
    orderItems: [
      {
        id: 'order-item-1',
        menuItemId: 'menu-item-1',
        nameSnapshot: 'Pizza',
        priceSnapshot: decimal(5900),
        quantity: 1,
        status: OrderItemStatus.PENDING,
        notes: null,
        preparationStation: {
          id: 'station-1',
          name: 'Cocina',
          stationType: 'KITCHEN',
          status: 'ACTIVE',
        },
        modifiers: [],
      },
    ],
    stationTickets: [
      {
        id: 'ticket-1',
        preparationStationId: 'station-1',
        status: StationTicketStatus.PENDING,
        sentAt: new Date('2026-07-08T12:00:01.000Z'),
        preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
      },
    ],
  });

  const billContext = (
    status: BillStatus,
    totalAmount: number,
    remainingAmount: number,
  ) => ({
    id: 'bill-1',
    status,
    tipAmount: decimal(0),
    totalAmount: decimal(totalAmount),
    remainingAmount: decimal(remainingAmount),
    activeChargeStatus: null,
    hasActiveDiscounts: false,
    hasActiveSplit: false,
  });

  const billLine = (overrides: Record<string, unknown> = {}) => ({
    id: 'line-1',
    orderItemId: 'order-item-1',
    status: BillItemStatus.OPEN,
    quantity: 1,
    refundedQuantity: 0,
    totalPrice: decimal(5900),
    discountAmount: decimal(0),
    ...overrides,
  });

  let service: CancelOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CancelOrderService(
      prisma,
      BranchAccessService,
      auditService,
      eventEmitter,
    );
    useTx();
    txMocks.orderUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.orderItemUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.billItemFindMany.mockResolvedValue([billLine()]);
    txMocks.billItemUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.billUpdate.mockResolvedValue({});
    txMocks.executeRaw.mockResolvedValue(3);
    lockBillContextMock.mockResolvedValue(
      billContext(BillStatus.OPEN, 5900, 5900),
    );
  });

  describe('order.cancelled event', () => {
    it('emits it once after cancelling a pre-production order', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');

      await service.execute(authUser, 'order-1', {});

      expect(emitMock).toHaveBeenCalledTimes(1);
      expect(emitMock).toHaveBeenCalledWith('order.cancelled', {
        orderId: 'order-1',
        branchId: 'branch-1',
      });
      expect(transactionMock.mock.invocationCallOrder[0]).toBeLessThan(
        emitMock.mock.invocationCallOrder[0],
      );
    });

    it('emits it once after cancelling an order in production', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('ADMIN');

      await service.execute(authUser, 'order-1', {});

      expect(emitMock).toHaveBeenCalledTimes(1);
      expect(emitMock).toHaveBeenCalledWith('order.cancelled', {
        orderId: 'order-1',
        branchId: 'branch-1',
      });
    });

    it('does not emit when the caller lacks permission', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('CASHIER');

      await expect(service.execute(authUser, 'order-1', {})).rejects.toThrow(
        ForbiddenException,
      );
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('does not emit when the order was already delivered', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.DELIVERED));
      asRole('ADMIN');

      await expect(service.execute(authUser, 'order-1', {})).rejects.toThrow(
        ConflictException,
      );
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('does not emit when the cancel loses the race', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');
      txMocks.orderUpdateMany.mockResolvedValue({ count: 0 });
      txMocks.orderFindUniqueOrThrow.mockResolvedValue({
        status: OrderStatus.CANCELLED,
      });

      await expect(service.execute(authUser, 'order-1', {})).rejects.toThrow(
        ConflictException,
      );
      expect(emitMock).not.toHaveBeenCalled();
    });
  });

  describe('pre-production orders', () => {
    it('cancels an awaiting payment QR order without touching the bill', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');

      const result = await service.execute(authUser, 'order-1', {});

      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(lockBillContextMock).not.toHaveBeenCalled();
      expect(txMocks.orderUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'order-1',
            status: {
              in: [
                OrderStatus.DRAFT,
                OrderStatus.AWAITING_PAYMENT,
                OrderStatus.PAYMENT_FAILED,
              ],
            },
          }),
        }),
      );
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'ORDER_CANCELLED',
          entityType: 'Order',
          entityId: 'order-1',
          restaurantId: 'restaurant-1',
          actorRole: 'ADMIN',
          before: { status: OrderStatus.AWAITING_PAYMENT, billId: 'bill-1' },
          after: { status: OrderStatus.CANCELLED },
        }),
      );
    });

    it('answers REFUND_REQUIRED when the diner paid between the read and the cancel', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');
      txMocks.orderUpdateMany.mockResolvedValue({ count: 0 });
      txMocks.orderFindUniqueOrThrow.mockResolvedValue({
        status: OrderStatus.ROUTED,
      });

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REFUND_REQUIRED',
        billId: 'bill-1',
      });
      expect(txMocks.orderItemUpdateMany).not.toHaveBeenCalled();
    });

    it('answers a plain 409 when the order was already cancelled', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');
      txMocks.orderUpdateMany.mockResolvedValue({ count: 0 });
      txMocks.orderFindUniqueOrThrow.mockResolvedValue({
        status: OrderStatus.CANCELLED,
      });

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).not.toHaveProperty(
        'code',
      );
    });
  });

  describe('queued and in-production orders', () => {
    it('lets a cashier cancel a ROUTED order, voids the lines and cancels the kitchen side', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('CASHIER');

      const result = await service.execute(authUser, 'order-1', {
        reason: 'cliente cambio de opinion',
      });

      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(txMocks.orderUpdateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-1'] },
          status: {
            in: [
              OrderStatus.CONFIRMED,
              OrderStatus.ROUTED,
              OrderStatus.IN_PREPARATION,
              OrderStatus.PARTIALLY_READY,
              OrderStatus.READY,
            ],
          },
        },
        data: {
          status: OrderStatus.CANCELLED,
          notes: 'cliente cambio de opinion',
        },
      });
      expect(txMocks.billItemUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            billId: 'bill-1',
            status: BillItemStatus.OPEN,
          }),
          data: { status: BillItemStatus.VOID },
        }),
      );
      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: { status: BillStatus.OPEN },
      });
      expect(reconcileBillSplit).not.toHaveBeenCalled();
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'ORDER_CANCELLED',
          entityId: 'order-1',
          actorRole: 'CASHIER',
          before: { status: OrderStatus.ROUTED, billId: 'bill-1' },
          reason: 'cliente cambio de opinion',
        }),
      );
      expect(voidStationTicketPrint).toHaveBeenCalledWith(
        expect.anything(),
        { orderIds: ['order-1'] },
        { reason: 'cliente cambio de opinion', actorStaffUserId: 'staff-1' },
      );
      expect(txMocks.executeRaw).toHaveBeenCalledTimes(1);

      const kitchenWrite = txMocks.executeRaw.mock.calls[0][0] as Prisma.Sql;

      expect(kitchenWrite.sql).toContain('UPDATE station_tickets');
      expect(kitchenWrite.sql).toContain('UPDATE station_ticket_items');
      expect(kitchenWrite.sql).toContain('UPDATE order_items');
      expect(kitchenWrite.values).toEqual(
        expect.arrayContaining([['order-1'], ['order-item-1']]),
      );
    });

    it('answers from the order it read: cancelled order, items and tickets, with the reason as note', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('CASHIER');

      const result = await service.execute(authUser, 'order-1', {
        reason: 'cliente cambio de opinion',
      });

      expect(orderFindUniqueMock).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        orderId: 'order-1',
        status: OrderStatus.CANCELLED,
        notes: 'cliente cambio de opinion',
        items: [{ orderItemId: 'order-item-1', status: 'CANCELLED' }],
        stationTickets: [
          {
            stationTicketId: 'ticket-1',
            status: StationTicketStatus.CANCELLED,
          },
        ],
      });
    });

    it.each(['WAITER', 'KITCHEN', 'BAR'])(
      'tells a %s who can cancel instead of the generic permission error',
      async (role) => {
        orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
        asRole(role);

        await expect(
          service.execute(authUser, 'order-1', {}),
        ).rejects.toMatchObject({
          message:
            'Solo caja, supervisor o admin puede anular una orden; avisa a caja.',
        });
        expect(transactionMock).not.toHaveBeenCalled();
      },
    );

    it('asks the access service about every operative role so the waiter reaches the specific message', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('WAITER');

      await expect(
        service.execute(authUser, 'order-1', {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(ensureAccessMock.mock.calls[0][2]).toEqual(
        expect.arrayContaining(['ADMIN', 'SUPERVISOR', 'CASHIER', 'WAITER']),
      );
    });

    it('refuses to cancel an in-production order while a terminal charge is active on the bill', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('ADMIN');
      lockBillContextMock.mockResolvedValue({
        ...billContext(BillStatus.OPEN, 5900, 5900),
        activeChargeStatus: 'SENT',
      });

      await expect(
        service.execute(authUser, 'order-1', { reason: 'Error de cocina' }),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });

      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(txMocks.orderUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.billItemFindMany).not.toHaveBeenCalled();
    });

    it('still blocks a CASHIER from cancelling an order that is IN_PREPARATION', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('CASHIER');

      await expect(
        service.execute(authUser, 'order-1', {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('allows an ADMIN to cancel an order that is IN_PREPARATION', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('ADMIN');

      const result = await service.execute(authUser, 'order-1', {});

      expect(result.status).toBe(OrderStatus.CANCELLED);
    });

    it('rejects with 409 and writes nothing when the order was delivered after the read', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.READY));
      asRole('ADMIN');
      txMocks.orderUpdateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.execute(authUser, 'order-1', {}),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(txMocks.billItemUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.executeRaw).not.toHaveBeenCalled();
    });

    it('rejects a delivered order without opening a transaction', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.DELIVERED));
      asRole('ADMIN');

      await expect(
        service.execute(authUser, 'order-1', {}),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('answers REFUND_REQUIRED when the bill payments already cover the order', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.CONFIRMED));
      asRole('ADMIN');
      lockBillContextMock.mockResolvedValue(
        billContext(BillStatus.PAID, 5900, 0),
      );

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REFUND_REQUIRED',
        billId: 'bill-1',
      });
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
    });

    it('keeps an ABANDONED bill ABANDONED while its totals shrink', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('SUPERVISOR');
      lockBillContextMock.mockResolvedValue(
        billContext(BillStatus.ABANDONED, 5900, 5900),
      );

      await service.execute(authUser, 'order-1', {});

      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: {
          status: BillStatus.ABANDONED,
          totalAmount: decimal(0),
          remainingAmount: decimal(0),
        },
      });
    });

    it('keeps an ABANDONED bill ABANDONED when part of it was paid', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION),
      );
      asRole('SUPERVISOR');
      lockBillContextMock.mockResolvedValue(
        billContext(BillStatus.ABANDONED, 5900, 3000),
      );
      txMocks.billItemFindMany.mockResolvedValue([
        billLine({ totalPrice: decimal(3000) }),
        billLine({
          id: 'line-2',
          orderItemId: 'other-item',
          totalPrice: decimal(2900),
        }),
      ]);

      await service.execute(authUser, 'order-1', {});

      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: { status: BillStatus.ABANDONED, remainingAmount: decimal(0) },
      });
    });

    it('keeps the regular status rules on a partially paid open bill', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('ADMIN');
      lockBillContextMock.mockResolvedValue(
        billContext(BillStatus.PARTIALLY_PAID, 10000, 6000),
      );
      txMocks.billItemFindMany.mockResolvedValue([
        billLine({ totalPrice: decimal(2000) }),
        billLine({
          id: 'line-2',
          orderItemId: 'other-item',
          totalPrice: decimal(8000),
        }),
      ]);

      await service.execute(authUser, 'order-1', {});

      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: {
          status: BillStatus.PARTIALLY_PAID,
          remainingAmount: decimal(4000),
        },
      });
    });

    it('reconciles the split only when the bill has an active one', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('ADMIN');
      lockBillContextMock.mockResolvedValue({
        ...billContext(BillStatus.OPEN, 5900, 5900),
        hasActiveSplit: true,
      });

      await service.execute(authUser, 'order-1', {});

      expect(reconcileBillSplit).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
      );
    });
  });

  describe('paid and refunded orders', () => {
    const line = (refundedQuantity: number, quantity = 2) =>
      billLine({ quantity, refundedQuantity });

    it('answers REFUND_REQUIRED for a paid order that was not refunded', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');
      txMocks.billItemFindMany.mockResolvedValue([line(0)]);

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      const body = (error as ConflictException).getResponse() as {
        code: string;
        billId: string;
        message: string;
      };
      expect(body.code).toBe('REFUND_REQUIRED');
      expect(body.billId).toBe('bill-1');
      expect(body.message).toMatch(/reembolsar/i);
      expect(txMocks.orderUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.executeRaw).not.toHaveBeenCalled();
    });

    it('stops the kitchen after a full refund without touching the bill', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION, PaymentPolicy.PREPAID),
      );
      asRole('SUPERVISOR');
      txMocks.billItemFindMany.mockResolvedValue([
        line(2),
        billLine({ id: 'line-2', quantity: 1, refundedQuantity: 1 }),
      ]);

      const result = await service.execute(authUser, 'order-1', {
        reason: 'pedido equivocado',
      });

      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(txMocks.billItemUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(voidStationTicketPrint).toHaveBeenCalledWith(
        expect.anything(),
        { orderIds: ['order-1'] },
        { reason: 'pedido equivocado', actorStaffUserId: 'staff-1' },
      );
      expect(txMocks.executeRaw).toHaveBeenCalledTimes(1);
    });

    it('still requires a supervisor to stop an in-production order after the refund', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION, PaymentPolicy.PREPAID),
      );
      asRole('CASHIER');

      await expect(
        service.execute(authUser, 'order-1', {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets a cashier stop a queued order after the refund', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.ROUTED, PaymentPolicy.PREPAID),
      );
      asRole('CASHIER');
      txMocks.billItemFindMany.mockResolvedValue([line(2)]);

      const result = await service.execute(authUser, 'order-1', {});

      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
    });

    it('answers ORDER_HAS_REFUNDED_ITEMS when only part of the order was refunded', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.ROUTED, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');
      txMocks.billItemFindMany.mockResolvedValue([
        line(2),
        billLine({ id: 'line-2', quantity: 1, refundedQuantity: 0 }),
      ]);

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'ORDER_HAS_REFUNDED_ITEMS',
      });
      expect(txMocks.orderUpdateMany).not.toHaveBeenCalled();
    });

    it('answers ORDER_HAS_REFUNDED_ITEMS for a partly refunded postpaid order', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('ADMIN');
      txMocks.billItemFindMany.mockResolvedValue([line(1)]);

      const error = await service
        .execute(authUser, 'order-1', {})
        .catch((caught: unknown) => caught);

      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'ORDER_HAS_REFUNDED_ITEMS',
      });
    });
  });
});
