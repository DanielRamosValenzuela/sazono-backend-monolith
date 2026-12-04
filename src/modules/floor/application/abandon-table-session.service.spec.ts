import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { AbandonTableSessionService } from './abandon-table-session.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';

const lockBillContextMock = jest.fn();

jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (...args: unknown[]): unknown =>
    lockBillContextMock(...args),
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

jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));

const decimal = (value: number) => new Prisma.Decimal(value);

describe('AbandonTableSessionService', () => {
  const tableSessionFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    tableSession: {
      findUnique: tableSessionFindUniqueMock,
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

  const tx = {
    tableSession: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
    bill: { update: jest.fn() },
    billItem: { findMany: jest.fn(), updateMany: jest.fn() },
    table: { update: jest.fn() },
    order: { findMany: jest.fn(), updateMany: jest.fn() },
    paymentAttempt: { updateMany: jest.fn(), findFirst: jest.fn() },
    orderItem: { updateMany: jest.fn() },
    $queryRaw: jest.fn((query: { values: unknown[] }) =>
      Promise.resolve((query.values[0] as string[]).map((id) => ({ id }))),
    ),
    $executeRaw: jest.fn(),
  };

  const billContext = (overrides: Record<string, unknown> = {}) => ({
    id: 'bill-1',
    status: BillStatus.OPEN,
    tipAmount: decimal(0),
    totalAmount: decimal(15800),
    remainingAmount: decimal(15800),
    activeChargeStatus: null,
    hasActiveDiscounts: false,
    hasActiveSplit: false,
    ...overrides,
  });

  const lineFor = (orderId: string, totalPrice = 2000) => ({
    id: `${orderId}-line`,
    orderItemId: `${orderId}-item`,
    status: BillItemStatus.OPEN,
    quantity: 1,
    refundedQuantity: 0,
    totalPrice: decimal(totalPrice),
    discountAmount: decimal(0),
  });

  const liveOrder = (
    id: string,
    status: OrderStatus,
    paymentPolicy: PaymentPolicy = PaymentPolicy.POSTPAID,
  ) => ({
    id,
    billId: 'bill-1',
    status,
    paymentPolicy,
    orderItems: [
      {
        id: `${id}-item`,
        nameSnapshot: 'Papas',
        status: OrderItemStatus.PENDING,
      },
    ],
  });

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  let service: AbandonTableSessionService;

  const statementsOf = () => {
    const functions = [
      tx.tableSession.findUniqueOrThrow,
      tx.tableSession.update,
      tx.bill.update,
      tx.billItem.findMany,
      tx.billItem.updateMany,
      tx.table.update,
      tx.order.findMany,
      tx.order.updateMany,
      tx.paymentAttempt.updateMany,
      tx.paymentAttempt.findFirst,
      tx.orderItem.updateMany,
      tx.$queryRaw,
      tx.$executeRaw,
      lockBillContextMock,
      jest.mocked(voidStationTicketPrint),
      jest.mocked(reconcileBillSplit),
      auditRecordMock,
    ];

    return functions.reduce((total, fn) => total + fn.mock.calls.length, 0);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AbandonTableSessionService(
      prisma,
      BranchAccessService,
      auditService,
    );
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    tableSessionFindUniqueMock.mockResolvedValue({
      id: 'session-1',
      tableId: 'table-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      openedBySource: 'WAITER',
      openedAt: new Date('2026-07-07T12:00:00.000Z'),
      isCounter: false,
      bill: {
        id: 'bill-1',
        status: BillStatus.PARTIALLY_PAID,
        remainingAmount: new Prisma.Decimal('5900'),
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['CASHIER'],
    });
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: { status: BillStatus.OPEN },
    });
    tx.tableSession.update.mockResolvedValue({
      id: 'session-1',
      tableId: 'table-1',
      branchId: 'branch-1',
      status: TableSessionStatus.ABANDONED,
      openedBySource: 'WAITER',
      openedAt: new Date('2026-07-07T12:00:00.000Z'),
      closeReason: 'Clientes se fueron sin pagar.',
      closedAt: new Date('2026-07-07T13:00:00.000Z'),
    });
    tx.bill.update.mockResolvedValue({});
    lockBillContextMock.mockResolvedValue(billContext());
    tx.billItem.findMany.mockResolvedValue([]);
    tx.billItem.updateMany.mockResolvedValue({ count: 1 });
    tx.table.update.mockResolvedValue({});
    tx.order.findMany.mockResolvedValue([]);
    tx.order.updateMany.mockImplementation(
      (args: { where: { id: { in: string[] } } }) =>
        Promise.resolve({ count: args.where.id.in.length }),
    );
    tx.paymentAttempt.updateMany.mockResolvedValue({ count: 0 });
    tx.paymentAttempt.findFirst.mockResolvedValue(null);
    tx.orderItem.updateMany.mockResolvedValue({ count: 1 });
    tx.$executeRaw.mockResolvedValue(3);
  });

  const abandon = () =>
    service.execute(authUser, 'session-1', {
      closeReason: 'Clientes se fueron sin pagar.',
    });

  it('marks the session and bill as abandoned and frees the table', async () => {
    const result = await abandon();

    expect(result.status).toBe(TableSessionStatus.ABANDONED);
    expect(tx.bill.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'bill-1' },
        data: expect.objectContaining({ status: BillStatus.ABANDONED }),
      }),
    );
    expect(tx.table.update).toHaveBeenCalled();
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'CASHIER',
      action: 'TABLE_SESSION_ABANDONED',
      entityType: 'TableSession',
      entityId: 'session-1',
      before: {
        status: TableSessionStatus.OPEN,
        billId: 'bill-1',
        billStatus: BillStatus.PARTIALLY_PAID,
        remainingAmount: '5900',
        isCounter: false,
      },
      after: { status: TableSessionStatus.ABANDONED },
      reason: 'Clientes se fueron sin pagar.',
    });
  });

  it('locks the bill before re-reading the session', async () => {
    await abandon();

    expect(lockBillContextMock).toHaveBeenCalledWith(tx, 'bill-1');
    expect(lockBillContextMock.mock.invocationCallOrder[0]).toBeLessThan(
      tx.tableSession.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
  });

  it('refuses with BILL_HAS_ACTIVE_CHARGE before reading or writing anything else', async () => {
    lockBillContextMock.mockResolvedValue(
      billContext({ activeChargeStatus: 'UNKNOWN' }),
    );

    const error = await abandon().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'BILL_HAS_ACTIVE_CHARGE',
    });
    expect(tx.tableSession.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(tx.tableSession.update).not.toHaveBeenCalled();
  });

  describe('payment in progress', () => {
    it('refuses with PAYMENT_IN_PROGRESS when a pending attempt is a few seconds old, changing nothing', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-04T15:00:00.000Z'));
      tx.paymentAttempt.findFirst.mockResolvedValue({ id: 'attempt-1' });

      try {
        const error = await abandon().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toEqual({
          message:
            'Hay un pago en curso sobre esta cuenta. Espera unos segundos e inténtalo de nuevo.',
          code: 'PAYMENT_IN_PROGRESS',
        });
        expect(tx.paymentAttempt.findFirst).toHaveBeenCalledWith({
          where: {
            billId: 'bill-1',
            status: 'PENDING',
            createdAt: { gte: new Date('2026-12-04T14:59:30.000Z') },
          },
          select: { id: true },
        });
        expect(tx.order.findMany).not.toHaveBeenCalled();
        expect(tx.tableSession.update).not.toHaveBeenCalled();
        expect(tx.bill.update).not.toHaveBeenCalled();
        expect(auditRecordMock).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('checks after the account lock and the active charge guard', async () => {
      await abandon();

      expect(lockBillContextMock.mock.invocationCallOrder[0]).toBeLessThan(
        tx.paymentAttempt.findFirst.mock.invocationCallOrder[0],
      );
    });

    it('proceeds when no recent pending attempt exists', async () => {
      const result = await abandon();

      expect(result.status).toBe(TableSessionStatus.ABANDONED);
    });

    it('does not look for attempts when the session has no bill', async () => {
      tableSessionFindUniqueMock.mockResolvedValue({
        id: 'session-1',
        tableId: 'table-1',
        branchId: 'branch-1',
        status: TableSessionStatus.OPEN,
        openedBySource: 'WAITER',
        openedAt: new Date('2026-07-07T12:00:00.000Z'),
        isCounter: false,
        bill: null,
      });

      await abandon();

      expect(tx.paymentAttempt.findFirst).not.toHaveBeenCalled();
    });
  });

  it('rejects when the bill got paid while waiting for the lock', async () => {
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      bill: { status: BillStatus.PAID },
    });

    await expect(abandon()).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.tableSession.update).not.toHaveBeenCalled();
    expect(tx.bill.update).not.toHaveBeenCalled();
  });

  it('answers 409 when the session was closed while waiting for the lock', async () => {
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.CLOSED,
      bill: { status: BillStatus.PAID },
    });

    const error = await abandon().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'TABLE_SESSION_NOT_ACTIVE',
    });
  });

  describe('live orders', () => {
    it('cancels an order nobody started and takes it off the debt', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('order-1', OrderStatus.ROUTED),
      ]);
      tx.billItem.findMany.mockResolvedValue([lineFor('order-1')]);
      lockBillContextMock.mockResolvedValue(
        billContext({ hasActiveSplit: true }),
      );

      await abandon();

      expect(tx.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { in: ['order-1'] } }),
          data: expect.objectContaining({ status: OrderStatus.CANCELLED }),
        }),
      );
      expect(tx.billItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'VOID' },
        }),
      );
      expect(reconcileBillSplit).toHaveBeenCalledWith(tx, 'bill-1');
      expect(voidStationTicketPrint).toHaveBeenCalledWith(
        tx,
        { orderIds: ['order-1'] },
        {
          reason: 'Clientes se fueron sin pagar.',
          actorStaffUserId: 'staff-1',
        },
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      const statusWrites = tx.bill.update.mock.calls.map(
        (call) => (call[0] as { data: { status: BillStatus } }).data.status,
      );
      expect(statusWrites[statusWrites.length - 1]).toBe(BillStatus.ABANDONED);
    });

    it('marks an order already in preparation as delivered and keeps its debt', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('order-2', OrderStatus.IN_PREPARATION),
      ]);

      await abandon();

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-2'] },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
        },
        data: { status: OrderStatus.DELIVERED },
      });
      expect(tx.billItem.updateMany).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('cancels orders still waiting for the diner payment', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder(
          'order-3',
          OrderStatus.AWAITING_PAYMENT,
          PaymentPolicy.PREPAID,
        ),
      ]);

      await abandon();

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
      expect(tx.paymentAttempt.updateMany).toHaveBeenCalledWith({
        where: {
          orderId: { in: ['order-3'] },
          status: 'PENDING',
          provider: 'MANUAL',
        },
        data: { status: 'FAILED', failureReason: 'Mesa cerrada' },
      });
      expect(tx.bill.update).toHaveBeenCalledTimes(1);
    });

    it('refuses to abandon while a paid order that nobody started still needs its refund', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('order-4', OrderStatus.ROUTED, PaymentPolicy.PREPAID),
      ]);
      tx.billItem.findMany.mockResolvedValue([lineFor('order-4')]);

      const error = await abandon().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REFUND_REQUIRED',
      });
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });
  });

  describe('several live orders', () => {
    const mixedOrders = () => [
      liveOrder('a', OrderStatus.ROUTED),
      liveOrder('b', OrderStatus.CONFIRMED),
      liveOrder('c', OrderStatus.IN_PREPARATION),
      liveOrder('d', OrderStatus.READY),
      liveOrder('e', OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      liveOrder('f', OrderStatus.ROUTED),
    ];

    const arrangeMixed = () => {
      tx.order.findMany.mockResolvedValue(mixedOrders());
      tx.billItem.findMany.mockResolvedValue(
        ['a', 'b', 'c', 'd', 'f'].map((id) => lineFor(id)),
      );
    };

    it('cancels every unstarted order, delivers the started ones and drops the unpaid ones, each in one write', async () => {
      arrangeMixed();

      await abandon();

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['a', 'b', 'f'] },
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
        data: { status: OrderStatus.CANCELLED, notes: expect.any(String) },
      });
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['c', 'd'] },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
        },
        data: { status: OrderStatus.DELIVERED },
      });
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['e'] },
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
      expect(tx.billItem.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.billItem.updateMany).toHaveBeenCalledWith({
        where: {
          billId: 'bill-1',
          orderItemId: { in: ['a-item', 'b-item', 'f-item'] },
          status: BillItemStatus.OPEN,
        },
        data: { status: BillItemStatus.VOID },
      });
      expect(voidStationTicketPrint).toHaveBeenCalledTimes(1);
      expect(voidStationTicketPrint).toHaveBeenCalledWith(
        tx,
        { orderIds: ['a', 'b', 'f'] },
        expect.anything(),
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect((tx.$executeRaw.mock.calls[0][0] as Prisma.Sql).values).toEqual(
        expect.arrayContaining([
          ['a', 'b', 'f'],
          ['a-item', 'b-item', 'f-item'],
        ]),
      );
    });

    it('recomputes the bill once for all the cancelled orders and keeps the debt of the delivered ones', async () => {
      arrangeMixed();
      lockBillContextMock.mockResolvedValue(
        billContext({
          totalAmount: decimal(10000),
          remainingAmount: decimal(10000),
        }),
      );

      await abandon();

      const recompute = tx.bill.update.mock.calls[0][0] as {
        data: { totalAmount: Prisma.Decimal; remainingAmount: Prisma.Decimal };
      };

      expect(tx.bill.update).toHaveBeenCalledTimes(2);
      expect(recompute.data.totalAmount).toEqual(decimal(4000));
      expect(recompute.data.remainingAmount).toEqual(decimal(4000));
    });

    it('takes the bill lock once and does not repeat any query per order', async () => {
      arrangeMixed();
      await abandon();
      const mixedStatements = statementsOf();

      jest.clearAllMocks();
      tx.order.findMany.mockResolvedValue([
        liveOrder('a', OrderStatus.ROUTED),
        liveOrder('c', OrderStatus.IN_PREPARATION),
        liveOrder('e', OrderStatus.AWAITING_PAYMENT, PaymentPolicy.PREPAID),
      ]);
      tx.billItem.findMany.mockResolvedValue(
        ['a', 'c'].map((id) => lineFor(id)),
      );
      await abandon();
      const smallStatements = statementsOf();

      expect(lockBillContextMock).toHaveBeenCalledTimes(1);
      expect(mixedStatements).toBe(smallStatements);
    });

    it('issues the same statements for one cancellable order as for six', async () => {
      tx.order.findMany.mockResolvedValue([liveOrder('a', OrderStatus.ROUTED)]);
      tx.billItem.findMany.mockResolvedValue([lineFor('a')]);
      await abandon();
      const single = statementsOf();

      jest.clearAllMocks();
      const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
      tx.order.findMany.mockResolvedValue(
        ids.map((id) => liveOrder(id, OrderStatus.ROUTED)),
      );
      tx.billItem.findMany.mockResolvedValue(ids.map((id) => lineFor(id)));
      await abandon();

      expect(statementsOf()).toBe(single);
    });

    it('refuses the whole abandon when one unstarted order is paid and not refunded, cancelling none', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('a', OrderStatus.ROUTED),
        liveOrder('b', OrderStatus.ROUTED, PaymentPolicy.PREPAID),
        liveOrder('c', OrderStatus.ROUTED),
      ]);
      tx.billItem.findMany.mockResolvedValue(
        ['a', 'b', 'c'].map((id) => lineFor(id)),
      );

      const error = await abandon().catch((caught: unknown) => caught);

      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REFUND_REQUIRED',
        billId: 'bill-1',
      });
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.billItem.updateMany).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });

    it('answers 409 when any of the orders left the cancellable states after the read', async () => {
      tx.order.findMany.mockResolvedValue([
        liveOrder('a', OrderStatus.ROUTED),
        liveOrder('b', OrderStatus.ROUTED),
      ]);
      tx.billItem.findMany.mockResolvedValue(
        ['a', 'b'].map((id) => lineFor(id)),
      );
      tx.order.updateMany.mockResolvedValue({ count: 1 });

      await expect(abandon()).rejects.toBeInstanceOf(ConflictException);
      expect(tx.billItem.updateMany).not.toHaveBeenCalled();
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });
  });
});
