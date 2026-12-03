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
import { assertNoActiveTerminalCharge } from '../../payments/application/assert-no-active-terminal-charge';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import { CancelOrderService } from './cancel-order.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));
jest.mock(
  '../../payments/application/assert-no-active-terminal-charge',
  () => ({
    assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
  }),
);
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
  const orderFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    order: {
      findUnique: orderFindUniqueMock,
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const cancelledOrderRow = (id: string, paymentPolicy: PaymentPolicy) => ({
    id,
    tableSessionId: 'session-1',
    billId: 'bill-1',
    branchId: 'branch-1',
    source: 'WAITER',
    paymentPolicy,
    status: OrderStatus.CANCELLED,
    notes: null,
    submittedAt: new Date('2026-07-08T12:00:00.000Z'),
    createdAt: new Date('2026-07-08T12:00:00.000Z'),
    orderItems: [],
    stationTickets: [],
  });

  const txMocks = {
    orderUpdateMany: jest.fn(),
    orderFindUniqueOrThrow: jest.fn(),
    orderItemUpdateMany: jest.fn(),
    billItemCount: jest.fn(),
    billItemFindMany: jest.fn(),
    billItemUpdateMany: jest.fn(),
    billFindUniqueOrThrow: jest.fn(),
    billUpdate: jest.fn(),
    stationTicketUpdateMany: jest.fn(),
    stationTicketItemUpdateMany: jest.fn(),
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
            count: txMocks.billItemCount,
            findMany: txMocks.billItemFindMany,
            updateMany: txMocks.billItemUpdateMany,
          },
          bill: {
            findUniqueOrThrow: txMocks.billFindUniqueOrThrow,
            update: txMocks.billUpdate,
          },
          stationTicket: { updateMany: txMocks.stationTicketUpdateMany },
          stationTicketItem: {
            updateMany: txMocks.stationTicketItemUpdateMany,
          },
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
    branchId: 'branch-1',
    status,
    paymentPolicy,
    billId: 'bill-1',
    orderItems: [{ id: 'order-item-1' }],
  });

  const billRow = (
    status: BillStatus,
    totalAmount: number,
    remainingAmount: number,
  ) => ({
    id: 'bill-1',
    status,
    tipAmount: decimal(0),
    totalAmount: decimal(totalAmount),
    remainingAmount: decimal(remainingAmount),
  });

  let service: CancelOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CancelOrderService(prisma, BranchAccessService, auditService);
    useTx();
    txMocks.orderUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.orderItemUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.billItemCount.mockResolvedValue(0);
    txMocks.billItemFindMany.mockResolvedValue([]);
    txMocks.billItemUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.billUpdate.mockResolvedValue({});
    txMocks.stationTicketUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.stationTicketItemUpdateMany.mockResolvedValue({ count: 1 });
    txMocks.billFindUniqueOrThrow.mockResolvedValue(
      billRow(BillStatus.OPEN, 5900, 5900),
    );
    orderFindUniqueOrThrowMock.mockResolvedValue(
      cancelledOrderRow('order-1', PaymentPolicy.POSTPAID),
    );
  });

  describe('pre-production orders', () => {
    it('cancels an awaiting payment QR order without touching the bill', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      );
      asRole('ADMIN');

      const result = await service.execute(authUser, 'order-1', {});

      expect(result.status).toBe(OrderStatus.CANCELLED);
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
          id: 'order-1',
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
      expect(reconcileBillSplit).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
      );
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
      expect(voidStationTicketPrint).toHaveBeenCalled();
      expect(txMocks.stationTicketUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: StationTicketStatus.CANCELLED },
        }),
      );
      expect(txMocks.orderItemUpdateMany).toHaveBeenCalledWith({
        where: { orderId: 'order-1' },
        data: { status: OrderItemStatus.CANCELLED },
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
      jest.mocked(assertNoActiveTerminalCharge).mockRejectedValueOnce(
        new ConflictException({
          message: 'La cuenta tiene un cobro con terminal en curso.',
          code: 'BILL_HAS_ACTIVE_CHARGE',
        }),
      );

      await expect(
        service.execute(authUser, 'order-1', { reason: 'Error de cocina' }),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });

      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(txMocks.orderUpdateMany).not.toHaveBeenCalled();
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
      expect(txMocks.stationTicketUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.orderItemUpdateMany).not.toHaveBeenCalled();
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
      txMocks.billFindUniqueOrThrow.mockResolvedValue(
        billRow(BillStatus.PAID, 5900, 0),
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
      txMocks.billFindUniqueOrThrow.mockResolvedValue(
        billRow(BillStatus.ABANDONED, 5900, 5900),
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
      txMocks.billFindUniqueOrThrow.mockResolvedValue(
        billRow(BillStatus.ABANDONED, 5900, 3000),
      );
      txMocks.billItemFindMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ totalPrice: decimal(2900) }]);

      await service.execute(authUser, 'order-1', {});

      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: { status: BillStatus.ABANDONED, remainingAmount: decimal(0) },
      });
    });

    it('keeps the regular status rules on a partially paid open bill', async () => {
      orderFindUniqueMock.mockResolvedValue(orderRow(OrderStatus.ROUTED));
      asRole('ADMIN');
      txMocks.billFindUniqueOrThrow.mockResolvedValue(
        billRow(BillStatus.PARTIALLY_PAID, 10000, 6000),
      );
      txMocks.billItemFindMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ totalPrice: decimal(8000) }]);

      await service.execute(authUser, 'order-1', {});

      expect(txMocks.billUpdate.mock.calls[0][0]).toMatchObject({
        data: {
          status: BillStatus.PARTIALLY_PAID,
          remainingAmount: decimal(4000),
        },
      });
    });
  });

  describe('paid and refunded orders', () => {
    const line = (refundedQuantity: number, quantity = 2) => ({
      status: BillItemStatus.OPEN,
      quantity,
      refundedQuantity,
    });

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
      expect(txMocks.stationTicketUpdateMany).not.toHaveBeenCalled();
    });

    it('stops the kitchen after a full refund without touching the bill', async () => {
      orderFindUniqueMock.mockResolvedValue(
        orderRow(OrderStatus.IN_PREPARATION, PaymentPolicy.PREPAID),
      );
      asRole('SUPERVISOR');
      txMocks.billItemFindMany.mockResolvedValue([line(2), line(1, 1)]);

      const result = await service.execute(authUser, 'order-1', {
        reason: 'pedido equivocado',
      });

      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(txMocks.billItemUpdateMany).not.toHaveBeenCalled();
      expect(txMocks.billFindUniqueOrThrow).not.toHaveBeenCalled();
      expect(txMocks.billUpdate).not.toHaveBeenCalled();
      expect(voidStationTicketPrint).toHaveBeenCalledWith(
        expect.anything(),
        { orderId: 'order-1' },
        { reason: 'pedido equivocado', actorStaffUserId: 'staff-1' },
      );
      expect(txMocks.stationTicketUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: StationTicketStatus.CANCELLED },
        }),
      );
      expect(txMocks.stationTicketItemUpdateMany).toHaveBeenCalled();
      expect(txMocks.orderItemUpdateMany).toHaveBeenCalledWith({
        where: { orderId: 'order-1' },
        data: { status: OrderItemStatus.CANCELLED },
      });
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
      txMocks.billItemFindMany.mockResolvedValue([line(2), line(0, 1)]);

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
