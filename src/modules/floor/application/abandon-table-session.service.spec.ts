import { BadRequestException, ConflictException } from '@nestjs/common';
import {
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
import { lockBill } from '../../billing/application/lock-bill';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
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
jest.mock(
  '../../payments/application/assert-no-active-terminal-charge',
  () => ({
    assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
  }),
);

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
    bill: {
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    billItem: { count: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    table: { update: jest.fn() },
    order: { findMany: jest.fn(), updateMany: jest.fn() },
    paymentAttempt: { updateMany: jest.fn() },
    orderItem: { updateMany: jest.fn() },
    $queryRaw: jest.fn((query: { values: unknown[] }) =>
      Promise.resolve((query.values[0] as string[]).map((id) => ({ id }))),
    ),
    stationTicket: { updateMany: jest.fn() },
    stationTicketItem: { updateMany: jest.fn() },
  };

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
    tx.bill.findUniqueOrThrow.mockResolvedValue({
      id: 'bill-1',
      status: BillStatus.OPEN,
      tipAmount: decimal(0),
      totalAmount: decimal(15800),
      remainingAmount: decimal(15800),
    });
    tx.billItem.count.mockResolvedValue(0);
    tx.billItem.findMany.mockResolvedValue([]);
    tx.billItem.updateMany.mockResolvedValue({ count: 1 });
    tx.table.update.mockResolvedValue({});
    tx.order.findMany.mockResolvedValue([]);
    tx.order.updateMany.mockResolvedValue({ count: 1 });
    tx.paymentAttempt.updateMany.mockResolvedValue({ count: 0 });
    tx.orderItem.updateMany.mockResolvedValue({ count: 1 });
    tx.stationTicket.updateMany.mockResolvedValue({ count: 1 });
    tx.stationTicketItem.updateMany.mockResolvedValue({ count: 1 });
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

    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
      tx.tableSession.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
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

      await abandon();

      expect(tx.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'order-1' }),
          data: expect.objectContaining({ status: OrderStatus.CANCELLED }),
        }),
      );
      expect(tx.billItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'VOID' },
        }),
      );
      expect(reconcileBillSplit).toHaveBeenCalledWith(tx, 'bill-1');
      expect(voidStationTicketPrint).toHaveBeenCalled();
      expect(tx.stationTicket.updateMany).toHaveBeenCalled();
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

      const error = await abandon().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REFUND_REQUIRED',
      });
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });
  });
});
