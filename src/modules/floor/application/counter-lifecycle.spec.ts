import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  Role,
  TableSessionStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { AbandonStaleCounterSessionsService } from './abandon-stale-counter-sessions.service';
import { AbandonTableSessionService } from './abandon-table-session.service';
import { CloseTableSessionService } from './close-table-session.service';

const lockBillContextMock = jest.fn();

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (...args: unknown[]): unknown =>
    lockBillContextMock(...args),
}));
jest.mock('../../printing/application/void-station-ticket-print', () => ({
  voidStationTicketPrint: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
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

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

const liveOrder = (status: OrderStatus, id = 'order-1') => ({
  id,
  billId: 'bill-1',
  status,
  paymentPolicy: PaymentPolicy.POSTPAID,
  orderItems: [
    {
      id: `${id}-item`,
      nameSnapshot: 'Papas',
      status: OrderItemStatus.PENDING,
    },
  ],
});

const sweepFindManyMock = jest.fn();

const baseSession = {
  id: 'session-1',
  tableId: 'table-v',
  branchId: 'branch-1',
  status: TableSessionStatus.OPEN,
  openedBySource: 'WAITER',
  openedAt: new Date('2026-07-07T12:00:00.000Z'),
  closeReason: null,
  closedAt: null,
  assignedStaffUserId: null,
  guestCount: 1,
  isCounter: true,
  bill: { id: 'bill-1', remainingAmount: new Prisma.Decimal('0') },
};

describe('counter session lifecycle', () => {
  const findUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const prisma = {
    tableSession: { findUnique: findUniqueMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const access = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const auditRecord = jest.fn();
  const auditService = { record: auditRecord } as unknown as AuditService;

  const tx = {
    tableSession: {
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      updateMany: jest.fn(),
    },
    bill: { update: jest.fn(), updateMany: jest.fn() },
    billItem: { findMany: jest.fn(), updateMany: jest.fn() },
    $executeRaw: jest.fn(),
    table: { update: jest.fn() },
    order: { findMany: jest.fn(), updateMany: jest.fn() },
    paymentAttempt: { updateMany: jest.fn(), findFirst: jest.fn() },
    orderItem: { updateMany: jest.fn() },
    $queryRaw: jest.fn((query: { values: unknown[] }) =>
      Promise.resolve((query.values[0] as string[]).map((id) => ({ id }))),
    ),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    tx.tableSession.update.mockResolvedValue({
      ...baseSession,
      status: TableSessionStatus.CLOSED,
    });
    tx.tableSession.findUniqueOrThrow.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      bill: {
        totalAmount: new Prisma.Decimal('5900'),
        remainingAmount: new Prisma.Decimal('0'),
        status: BillStatus.OPEN,
      },
    });
    tx.tableSession.updateMany.mockResolvedValue({ count: 1 });
    tx.order.findMany.mockResolvedValue([]);
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    tx.orderItem.updateMany.mockResolvedValue({ count: 0 });
    tx.billItem.findMany.mockResolvedValue([]);
    tx.billItem.updateMany.mockResolvedValue({ count: 0 });
    tx.bill.update.mockResolvedValue({});
    tx.paymentAttempt.findFirst.mockResolvedValue(null);
    tx.$executeRaw.mockResolvedValue(0);
    lockBillContextMock.mockResolvedValue({
      id: 'bill-1',
      status: BillStatus.OPEN,
      tipAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(5900),
      remainingAmount: new Prisma.Decimal(5900),
      activeChargeStatus: null,
      hasActiveDiscounts: false,
      hasActiveSplit: false,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER],
    });
  });

  describe('close', () => {
    const service = new CloseTableSessionService(prisma, access, auditService);

    it('rejects with 409 while an order is still not delivered', async () => {
      findUniqueMock.mockResolvedValue(baseSession);
      tx.order.findMany.mockResolvedValue([liveOrder(OrderStatus.ROUTED)]);

      await expect(
        service.execute(authUser, 'session-1', {}),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tableSessionId: 'session-1',
            status: { notIn: ['CANCELLED', 'DELIVERED'] },
          },
        }),
      );
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });

    it('closes without touching the virtual table once everything is delivered', async () => {
      findUniqueMock.mockResolvedValue(baseSession);

      await service.execute(authUser, 'session-1', {});

      expect(tx.table.update).not.toHaveBeenCalled();
      expect(tx.bill.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: BillStatus.PAID }),
        }),
      );
    });
  });

  describe('abandon', () => {
    const service = new AbandonTableSessionService(
      prisma,
      access,
      auditService,
    );

    it('lets a waiter abandon a counter session without freeing a table', async () => {
      findUniqueMock.mockResolvedValue(baseSession);
      tx.tableSession.update.mockResolvedValue({
        ...baseSession,
        status: TableSessionStatus.ABANDONED,
      });

      const result = await service.execute(authUser, 'session-1', {
        closeReason: 'Se fue',
      });

      expect(result.status).toBe(TableSessionStatus.ABANDONED);
      expect(tx.table.update).not.toHaveBeenCalled();
    });

    it('still forbids a waiter from abandoning a normal table session', async () => {
      findUniqueMock.mockResolvedValue({ ...baseSession, isCounter: false });

      await expect(
        service.execute(authUser, 'session-1', { closeReason: 'Se fue' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('stale sweep', () => {
    const now = new Date('2026-07-08T12:00:00.000Z');
    const cutoff = new Date('2026-07-08T00:00:00.000Z');
    const prismaWithSweep = {
      tableSession: { findMany: sweepFindManyMock },
      $transaction: transactionMock,
    } as unknown as PrismaService;
    const service = new AbandonStaleCounterSessionsService(
      prismaWithSweep,
      auditService,
    );

    const candidate = (id: string) => ({
      id,
      branchId: 'branch-1',
      branch: { restaurantId: 'restaurant-1' },
      bill: { id: `bill-${id}` },
    });

    beforeEach(() => {
      sweepFindManyMock.mockReset();
    });

    it('only selects stale counter sessions without a recently updated live order', async () => {
      sweepFindManyMock.mockResolvedValue([]);

      expect(await service.execute(now)).toBe(0);
      expect(sweepFindManyMock).toHaveBeenCalledWith({
        where: {
          isCounter: true,
          status: {
            in: [TableSessionStatus.OPEN, TableSessionStatus.PAYMENT_COMPLETED],
          },
          openedAt: { lt: cutoff },
          orders: {
            none: {
              status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
              updatedAt: { gte: cutoff },
            },
          },
        },
        select: {
          id: true,
          branchId: true,
          branch: { select: { restaurantId: true } },
          bill: { select: { id: true } },
        },
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('abandons an unpaid session and its bill', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s1')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.OPEN },
      });

      expect(await service.execute(now)).toBe(1);
      expect(tx.tableSession.updateMany).toHaveBeenCalledWith({
        where: {
          id: 's1',
          status: {
            in: [TableSessionStatus.OPEN, TableSessionStatus.PAYMENT_COMPLETED],
          },
        },
        data: {
          status: TableSessionStatus.ABANDONED,
          closeReason: 'auto-expired',
          closedAt: now,
        },
      });
      expect(tx.bill.updateMany).toHaveBeenCalledWith({
        where: {
          tableSessionId: 's1',
          status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
        },
        data: {
          status: BillStatus.ABANDONED,
          closeReason: 'auto-expired',
          closedAt: now,
        },
      });
    });

    it('audits the automatic abandon without an actor', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s1')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.PARTIALLY_PAID },
      });

      await service.execute(now);

      expect(auditRecord).toHaveBeenCalledTimes(1);
      expect(auditRecord).toHaveBeenCalledWith(tx, {
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: null,
        actorRole: null,
        action: 'TABLE_SESSION_ABANDONED',
        entityType: 'TableSession',
        entityId: 's1',
        before: {
          status: TableSessionStatus.OPEN,
          billId: 'bill-s1',
          billStatus: BillStatus.PARTIALLY_PAID,
          isCounter: true,
        },
        after: { status: TableSessionStatus.ABANDONED, automatic: true },
        reason: 'auto-expired',
      });
    });

    it('audits the automatic close of a paid ticket as TABLE_SESSION_CLOSED', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s2')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.PAYMENT_COMPLETED,
        bill: { status: BillStatus.PAID },
      });

      await service.execute(now);

      expect(auditRecord).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'TABLE_SESSION_CLOSED',
          after: { status: TableSessionStatus.CLOSED, automatic: true },
          reason: 'auto-closed',
        }),
      );
    });

    it('does not audit when somebody else closed the session first', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s7')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.OPEN },
      });
      tx.tableSession.updateMany.mockResolvedValue({ count: 0 });

      await service.execute(now);

      expect(auditRecord).not.toHaveBeenCalled();
    });

    it('closes a fully paid ticket instead of marking it abandoned and keeps the bill PAID', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s2')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.PAYMENT_COMPLETED,
        bill: { status: BillStatus.PAID },
      });

      expect(await service.execute(now)).toBe(1);
      expect(tx.tableSession.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            status: TableSessionStatus.CLOSED,
            closeReason: 'auto-closed',
            closedAt: now,
          },
        }),
      );
      expect(tx.bill.updateMany).toHaveBeenCalledWith({
        where: {
          tableSessionId: 's2',
          status: BillStatus.PAID,
          closedAt: null,
        },
        data: { closeReason: 'auto-closed', closedAt: now },
      });
    });

    it('abandons a PAYMENT_COMPLETED ticket whose bill is not paid', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s3')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.PAYMENT_COMPLETED,
        bill: { status: BillStatus.PARTIALLY_PAID },
      });

      await service.execute(now);

      expect(tx.tableSession.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: TableSessionStatus.ABANDONED,
          }),
        }),
      );
    });

    it('cancels queued orders of an abandoned ticket and delivers produced ones', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s4')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.OPEN },
      });
      tx.order.findMany.mockResolvedValue([
        liveOrder(OrderStatus.AWAITING_PAYMENT, 'order-a'),
        liveOrder(OrderStatus.IN_PREPARATION, 'order-b'),
      ]);

      await service.execute(now);

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-b'] },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
        },
        data: { status: OrderStatus.DELIVERED },
      });
    });

    it('cancels all the queued orders of an abandoned ticket with one set of writes', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s7')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.OPEN },
      });
      tx.order.findMany.mockResolvedValue([
        liveOrder(OrderStatus.ROUTED, 'order-1'),
        liveOrder(OrderStatus.CONFIRMED, 'order-2'),
        liveOrder(OrderStatus.ROUTED, 'order-3'),
        liveOrder(OrderStatus.READY, 'order-4'),
      ]);
      tx.billItem.findMany.mockResolvedValue(
        ['order-1', 'order-2', 'order-3', 'order-4'].map((id) => ({
          id: `${id}-line`,
          orderItemId: `${id}-item`,
          status: 'OPEN',
          quantity: 1,
          refundedQuantity: 0,
          totalPrice: new Prisma.Decimal(1000),
          discountAmount: new Prisma.Decimal(0),
        })),
      );
      tx.order.updateMany.mockImplementation(
        (args: { where: { id: { in: string[] } } }) =>
          Promise.resolve({ count: args.where.id.in.length }),
      );

      expect(await service.execute(now)).toBe(1);

      expect(lockBillContextMock).toHaveBeenCalledTimes(1);
      expect(tx.billItem.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.billItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            orderItemId: {
              in: ['order-1-item', 'order-2-item', 'order-3-item'],
            },
          }),
        }),
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.bill.update).toHaveBeenCalledTimes(1);
    });

    it('leaves a session alone while its bill has an active terminal charge and sweeps the next one', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('busy'), candidate('s8')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.OPEN,
        bill: { status: BillStatus.OPEN },
      });
      tx.order.findMany
        .mockResolvedValueOnce([liveOrder(OrderStatus.ROUTED, 'order-1')])
        .mockResolvedValueOnce([]);
      lockBillContextMock
        .mockResolvedValueOnce({
          id: 'bill-1',
          status: BillStatus.OPEN,
          tipAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(1000),
          remainingAmount: new Prisma.Decimal(1000),
          activeChargeStatus: 'SENT',
          hasActiveDiscounts: false,
          hasActiveSplit: false,
        })
        .mockResolvedValueOnce({
          id: 'bill-2',
          status: BillStatus.OPEN,
          tipAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(0),
          remainingAmount: new Prisma.Decimal(0),
          activeChargeStatus: null,
          hasActiveDiscounts: false,
          hasActiveSplit: false,
        });

      expect(await service.execute(now)).toBe(1);
      expect(tx.billItem.updateMany).not.toHaveBeenCalled();
      expect(tx.tableSession.updateMany).toHaveBeenCalledTimes(1);
    });

    it('delivers the orders of a paid ticket instead of cancelling them', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s5')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.PAYMENT_COMPLETED,
        bill: { status: BillStatus.PAID },
      });
      tx.order.findMany.mockResolvedValue([
        liveOrder(OrderStatus.ROUTED, 'order-c'),
      ]);

      await service.execute(now);

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['order-c'] },
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
        },
        data: { status: OrderStatus.DELIVERED },
      });
    });

    it('skips a session somebody else already closed', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('s6')]);
      tx.tableSession.findUniqueOrThrow.mockResolvedValue({
        status: TableSessionStatus.CLOSED,
        bill: { status: BillStatus.PAID },
      });

      await service.execute(now);

      expect(tx.tableSession.updateMany).not.toHaveBeenCalled();
    });

    it('keeps sweeping when one session fails', async () => {
      sweepFindManyMock.mockResolvedValue([candidate('bad'), candidate('ok')]);
      tx.tableSession.findUniqueOrThrow
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({
          status: TableSessionStatus.OPEN,
          bill: { status: BillStatus.OPEN },
        });

      expect(await service.execute(now)).toBe(1);
      expect(tx.tableSession.updateMany).toHaveBeenCalledTimes(1);
    });
  });
});
