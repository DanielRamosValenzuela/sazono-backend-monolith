import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  Role,
  TableSessionOpenedBySource,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CloseTableSessionService } from './close-table-session.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { lockBill } from '../../billing/application/lock-bill';

jest.mock('../../billing/application/allocate-bill-number', () => ({
  allocateBillNumber: jest.fn().mockResolvedValue(7),
}));
jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

const sessionRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'session-1',
  tableId: 'table-1',
  branchId: 'branch-1',
  status: TableSessionStatus.OPEN,
  openedBySource: TableSessionOpenedBySource.WAITER,
  openedAt: new Date('2026-07-03T12:00:00.000Z'),
  closeReason: null,
  closedAt: null,
  isCounter: false,
  bill: { id: 'bill-1', remainingAmount: new Prisma.Decimal('0') },
  ...overrides,
});

const billRow = (
  status: BillStatus,
  totalAmount: string,
  remainingAmount = '0',
) => ({
  status,
  totalAmount: new Prisma.Decimal(totalAmount),
  remainingAmount: new Prisma.Decimal(remainingAmount),
});

const liveOrder = (
  id: string,
  status: OrderStatus,
  itemName: string,
  paymentPolicy: PaymentPolicy = PaymentPolicy.POSTPAID,
) => ({
  id,
  billId: 'bill-1',
  status,
  paymentPolicy,
  orderItems: [
    {
      id: `${id}-item`,
      nameSnapshot: itemName,
      status: OrderItemStatus.PENDING,
    },
  ],
});

describe('CloseTableSessionService', () => {
  const findUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    tableSession: {
      findUnique: findUniqueMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const tx = {
    bill: { create: jest.fn(), update: jest.fn() },
    tableSession: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
    table: { update: jest.fn() },
    order: { findMany: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
    paymentAttempt: { updateMany: jest.fn() },
    orderItem: { updateMany: jest.fn() },
    $queryRaw: jest.fn((query: { values: unknown[] }) =>
      Promise.resolve((query.values[0] as string[]).map((id) => ({ id }))),
    ),
  };

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  let service: CloseTableSessionService;

  const closeAs = (role: Role, dto: Record<string, unknown> = {}) => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [role],
    });

    return service.execute(authUser, 'session-1', dto);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CloseTableSessionService(
      prisma,
      BranchAccessService,
      auditService,
    );
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    findUniqueMock.mockResolvedValue(sessionRow());
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: billRow(BillStatus.PAID, '5900'),
    });
    tx.tableSession.update.mockResolvedValue(
      sessionRow({
        status: TableSessionStatus.CLOSED,
        closeReason: 'Caja cerrada',
        closedAt: new Date('2026-07-03T13:00:00.000Z'),
      }),
    );
    tx.bill.update.mockResolvedValue({});
    tx.bill.create.mockResolvedValue({ id: 'bill-created' });
    tx.table.update.mockResolvedValue({});
    tx.order.findMany.mockResolvedValue([]);
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    tx.order.count.mockResolvedValue(0);
    tx.paymentAttempt.updateMany.mockResolvedValue({ count: 0 });
    tx.orderItem.updateMany.mockResolvedValue({ count: 0 });
  });

  it('closes an active table session and frees the table', async () => {
    const result = await closeAs(Role.WAITER, { closeReason: 'Caja cerrada' });

    expect(tx.bill.create).not.toHaveBeenCalled();
    expect(tx.bill.update).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        status: BillStatus.PAID,
        resolvedByStaffUserId: 'staff-1',
        closeReason: 'Caja cerrada',
      }),
    });
    expect(tx.table.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: TableStatus.AVAILABLE } }),
    );
    expect(result.status).toBe(TableSessionStatus.CLOSED);
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: Role.WAITER,
      action: 'TABLE_SESSION_CLOSED',
      entityType: 'TableSession',
      entityId: 'session-1',
      before: {
        status: TableSessionStatus.OPEN,
        billId: 'bill-1',
        isCounter: false,
      },
      after: { status: TableSessionStatus.CLOSED },
      reason: 'Caja cerrada',
    });
  });

  it('locks the bill before reading the fresh session state', async () => {
    await closeAs(Role.WAITER);

    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
      tx.tableSession.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
  });

  it('creates the missing bill for a legacy active session before closing it', async () => {
    findUniqueMock.mockResolvedValue(sessionRow({ bill: null }));

    await closeAs(Role.CASHIER);

    expect(tx.bill.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tableSessionId: 'session-1',
        branchId: 'branch-1',
        status: BillStatus.OPEN,
      }),
    });
    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-created');
    expect(tx.bill.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'bill-created' } }),
    );
  });

  describe('final bill status', () => {
    const closedBillData = () =>
      (tx.bill.update.mock.calls[0] as [{ data: { status: BillStatus } }])[0]
        .data;

    it('keeps a settled bill PAID without counting orders', async () => {
      await closeAs(Role.WAITER);

      expect(closedBillData().status).toBe(BillStatus.PAID);
      expect(tx.order.count).not.toHaveBeenCalled();
    });

    it('marks an untouched OPEN bill with total 0 and no orders as VOID', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.OPEN, '0'),
      });

      await closeAs(Role.WAITER);

      expect(tx.order.count).toHaveBeenCalledWith({
        where: {
          tableSessionId: 'session-1',
          status: { not: OrderStatus.CANCELLED },
        },
      });
      expect(closedBillData().status).toBe(BillStatus.VOID);
      expect(tx.bill.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ resolvedByStaffUserId: 'staff-1' }),
        }),
      );
    });

    it('marks a bill whose orders were all cancelled as VOID on a counter session', async () => {
      findUniqueMock.mockResolvedValue(sessionRow({ isCounter: true }));
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.OPEN, '0'),
      });

      await closeAs(Role.CASHIER);

      expect(closedBillData().status).toBe(BillStatus.VOID);
      expect(tx.table.update).not.toHaveBeenCalled();
    });

    it('marks the bill created for a legacy session without orders as VOID', async () => {
      findUniqueMock.mockResolvedValue(sessionRow({ bill: null }));
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.OPEN, '0'),
      });

      await closeAs(Role.CASHIER);

      expect(tx.bill.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'bill-created' },
          data: expect.objectContaining({ status: BillStatus.VOID }),
        }),
      );
    });

    it('keeps PAID when a free item was ordered and not cancelled', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.OPEN, '0'),
      });
      tx.order.count.mockResolvedValue(1);

      await closeAs(Role.WAITER);

      expect(closedBillData().status).toBe(BillStatus.PAID);
    });

    it('keeps PAID for a bill fully settled by a 100% discount', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.PAID, '0'),
      });

      await closeAs(Role.WAITER);

      expect(closedBillData().status).toBe(BillStatus.PAID);
      expect(tx.order.count).not.toHaveBeenCalled();
    });

    it('counts orders only after unpaid ones were cancelled by the close', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: billRow(BillStatus.OPEN, '0'),
      });
      tx.order.findMany.mockResolvedValue([
        liveOrder('order-3', OrderStatus.AWAITING_PAYMENT, 'Papas fritas'),
      ]);

      await closeAs(Role.WAITER);

      expect(closedBillData().status).toBe(BillStatus.VOID);
      expect(tx.order.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        tx.order.count.mock.invocationCallOrder[0],
      );
    });
  });

  it('rejects closing a session with pending balance', async () => {
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: billRow(BillStatus.PARTIALLY_PAID, '20000', '15000'),
    });

    await expect(closeAs(Role.WAITER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.tableSession.update).not.toHaveBeenCalled();
    expect(tx.bill.update).not.toHaveBeenCalled();
  });

  it('rejects when the stale snapshot said paid but a new order raised the balance', async () => {
    findUniqueMock.mockResolvedValue(
      sessionRow({
        bill: { id: 'bill-1', remainingAmount: new Prisma.Decimal(0) },
      }),
    );
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: billRow(BillStatus.OPEN, '5900', '5900'),
    });

    await expect(closeAs(Role.CASHIER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.table.update).not.toHaveBeenCalled();
  });

  it('answers 409 when the session was closed while waiting for the bill lock', async () => {
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.CLOSED,
      bill: billRow(BillStatus.PAID, '5900'),
    });

    const error = await closeAs(Role.CASHIER).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'TABLE_SESSION_NOT_ACTIVE',
    });
    expect(tx.tableSession.update).not.toHaveBeenCalled();
  });

  describe('orders still in the kitchen', () => {
    beforeEach(() => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('order-1', OrderStatus.IN_PREPARATION, 'Lomo saltado'),
        liveOrder('order-2', OrderStatus.ROUTED, 'Pisco Sour'),
        liveOrder('order-3', OrderStatus.AWAITING_PAYMENT, 'Papas fritas'),
      ]);
    });

    it('answers 409 ORDERS_NOT_DELIVERED with the item names and closes nothing', async () => {
      const error = await closeAs(Role.WAITER).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'ORDERS_NOT_DELIVERED',
        items: ['Lomo saltado', 'Pisco Sour'],
        orderCount: 2,
      });
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });

    it('applies to virtual table sessions too', async () => {
      findUniqueMock.mockResolvedValue(sessionRow({ isCounter: true }));

      await expect(closeAs(Role.CASHIER)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('with force marks produced orders delivered and cancels the unpaid one', async () => {
      const result = await closeAs(Role.SUPERVISOR, { force: true });

      expect(result.status).toBe(TableSessionStatus.CLOSED);
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-3'] },
          status: {
            in: [
              OrderStatus.DRAFT,
              OrderStatus.AWAITING_PAYMENT,
              OrderStatus.PAYMENT_FAILED,
            ],
          },
        },
        data: { status: OrderStatus.CANCELLED },
      });
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-1', 'order-2'] },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
        },
        data: { status: OrderStatus.DELIVERED },
      });
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
        where: {
          orderId: { in: ['order-1', 'order-2'] },
          status: { not: OrderItemStatus.CANCELLED },
        },
        data: { status: OrderItemStatus.DELIVERED },
      });
    });

    it('does not let a waiter force the close', async () => {
      await expect(
        closeAs(Role.WAITER, { force: true }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(transactionMock).not.toHaveBeenCalled();
    });
  });

  it('cancels an unpaid QR order silently without asking for confirmation', async () => {
    tx.order.findMany.mockResolvedValue([
      liveOrder('order-3', OrderStatus.AWAITING_PAYMENT, 'Papas fritas'),
    ]);

    const result = await closeAs(Role.WAITER);

    expect(result.status).toBe(TableSessionStatus.CLOSED);
    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: OrderStatus.CANCELLED } }),
    );
    expect(tx.paymentAttempt.updateMany).toHaveBeenCalledWith({
      where: {
        orderId: { in: ['order-3'] },
        status: 'PENDING',
        provider: 'MANUAL',
      },
      data: { status: 'FAILED', failureReason: 'Mesa cerrada' },
    });
    expect(
      tx.paymentAttempt.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.order.updateMany.mock.invocationCallOrder[0]);
  });

  it('answers 409 BILL_BUSY instead of waiting when an unpaid QR order is being paid right now', async () => {
    tx.order.findMany.mockResolvedValue([
      liveOrder('order-3', OrderStatus.AWAITING_PAYMENT, 'Papas fritas'),
    ]);
    tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(closeAs(Role.WAITER)).rejects.toMatchObject({
      response: { code: 'BILL_BUSY' },
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.tableSession.update).not.toHaveBeenCalled();
  });
});
