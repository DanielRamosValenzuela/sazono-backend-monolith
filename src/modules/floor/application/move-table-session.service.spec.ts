import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { lockBill } from '../../billing/application/lock-bill';
import { retargetStationTicketPrints } from '../../printing/application/retarget-station-ticket-print';
import { MoveTableSessionService } from './move-table-session.service';
import type { TableAssistanceService } from './table-assistance.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../printing/application/retarget-station-ticket-print', () => ({
  retargetStationTicketPrints: jest.fn().mockResolvedValue(undefined),
}));

const lockBillMock = jest.mocked(lockBill);
const retargetMock = jest.mocked(retargetStationTicketPrints);

const SOURCE_TABLE = '11111111-1111-4111-8111-111111111111';
const TARGET_TABLE = '22222222-2222-4222-8222-222222222222';
const OTHER_TABLE = '33333333-3333-4333-8333-333333333333';

const sessionRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'session-1',
  tableId: SOURCE_TABLE,
  branchId: 'branch-1',
  status: TableSessionStatus.OPEN,
  openedBySource: 'WAITER',
  openedAt: new Date('2026-12-04T12:00:00.000Z'),
  closeReason: null,
  closedAt: null,
  assignedStaffUserId: 'staff-9',
  guestCount: 2,
  isCounter: false,
  bill: { id: 'bill-1', status: 'OPEN' },
  table: { code: 'A1' },
  ...overrides,
});

const targetRow = (overrides: Record<string, unknown> = {}) => ({
  id: TARGET_TABLE,
  code: 'B2',
  status: TableStatus.AVAILABLE,
  isVirtual: false,
  tableSessions: [],
  ...overrides,
});

describe('MoveTableSessionService', () => {
  const sessionFindUnique = jest.fn();
  const tableFindFirst = jest.fn();
  const transaction = jest.fn();
  const prisma = {
    tableSession: { findUnique: sessionFindUnique },
    table: { findFirst: tableFindFirst },
    $transaction: transaction,
  } as unknown as PrismaService;

  const ensureAccess = jest.fn();
  const branchAccess = { ensureAccess } as unknown as BranchAccessService;
  const auditRecord = jest.fn();
  const audit = { record: auditRecord } as unknown as AuditService;
  const relocate = jest.fn();
  const assistance = { relocate } as unknown as TableAssistanceService;

  const tx = {
    tableSession: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
    table: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
    order: { count: jest.fn(), findMany: jest.fn() },
  };

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: MoveTableSessionService;

  const move = (dto: Record<string, unknown> = {}) =>
    service.execute(authUser, 'session-1', {
      targetTableId: TARGET_TABLE,
      expectedTableId: SOURCE_TABLE,
      ...dto,
    });

  type HttpFailure = Error & { getResponse: () => Record<string, unknown> };

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected a rejection');
      },
      (error: unknown) => error as HttpFailure,
    );

  const codeOf = (error: unknown) =>
    (error as { getResponse: () => { code?: string } }).getResponse().code;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new MoveTableSessionService(
      prisma,
      branchAccess,
      audit,
      assistance,
    );
    transaction.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    sessionFindUnique.mockResolvedValue(sessionRow());
    tableFindFirst.mockResolvedValue(targetRow());
    ensureAccess.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['WAITER'],
    });
    tx.tableSession.findUniqueOrThrow.mockResolvedValue(sessionRow());
    tx.tableSession.update.mockResolvedValue(
      sessionRow({ tableId: TARGET_TABLE }),
    );
    tx.table.findUniqueOrThrow.mockResolvedValue({
      status: TableStatus.AVAILABLE,
    });
    tx.table.update.mockResolvedValue({});
    tx.order.count.mockResolvedValue(0);
    tx.order.findMany.mockResolvedValue([
      {
        id: 'order-1',
        billId: 'bill-1',
        status: OrderStatus.IN_PREPARATION,
        paymentPolicy: 'POSTPAID',
        orderItems: [],
      },
      {
        id: 'order-2',
        billId: 'bill-1',
        status: OrderStatus.CONFIRMED,
        paymentPolicy: 'POSTPAID',
        orderItems: [],
      },
    ]);
    relocate.mockResolvedValue(undefined);
  });

  it('moves the session, frees the old table, occupies the new one and audits it', async () => {
    const result = await move();

    expect(result).toMatchObject({
      tableSessionId: 'session-1',
      tableId: TARGET_TABLE,
      previousTableId: SOURCE_TABLE,
      moved: true,
      status: TableSessionStatus.OPEN,
      guestCount: 2,
      assignedStaffUserId: 'staff-9',
      closeReason: null,
      closedAt: null,
    });
    expect(tx.tableSession.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { tableId: TARGET_TABLE },
    });
    expect(tx.table.update).toHaveBeenCalledWith({
      where: { id: SOURCE_TABLE },
      data: { status: TableStatus.AVAILABLE },
    });
    expect(tx.table.update).toHaveBeenCalledWith({
      where: { id: TARGET_TABLE },
      data: { status: TableStatus.OCCUPIED },
    });
    expect(auditRecord).toHaveBeenCalledWith(tx, {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'WAITER',
      action: 'TABLE_SESSION_MOVED',
      entityType: 'TableSession',
      entityId: 'session-1',
      before: { tableId: SOURCE_TABLE, tableCode: 'A1', billId: 'bill-1' },
      after: { tableId: TARGET_TABLE, tableCode: 'B2' },
    });
  });

  it('uses the table the session sits in after the lock for the freed table, labels, audit and notice', async () => {
    tx.tableSession.findUniqueOrThrow.mockResolvedValue(
      sessionRow({ tableId: OTHER_TABLE, table: { code: 'C3' } }),
    );

    const result = await service.execute(authUser, 'session-1', {
      targetTableId: TARGET_TABLE,
    });

    expect(result).toMatchObject({ moved: true, previousTableId: OTHER_TABLE });
    expect(tx.table.update).toHaveBeenCalledWith({
      where: { id: OTHER_TABLE },
      data: { status: TableStatus.AVAILABLE },
    });
    expect(tx.table.update).not.toHaveBeenCalledWith({
      where: { id: SOURCE_TABLE },
      data: { status: TableStatus.AVAILABLE },
    });
    expect(retargetMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ fromLabel: 'MESA C3', toLabel: 'MESA B2' }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        before: { tableId: OTHER_TABLE, tableCode: 'C3', billId: 'bill-1' },
      }),
    );
    expect(relocate).toHaveBeenCalledWith(
      OTHER_TABLE,
      TARGET_TABLE,
      'session-1',
    );
  });

  it('retargets the prints of the orders already in the kitchen with the new labels', async () => {
    await move();

    expect(retargetMock).toHaveBeenCalledWith(tx, {
      orderIds: ['order-1', 'order-2'],
      fromLabel: 'MESA A1',
      toLabel: 'MESA B2',
      actorStaffUserId: 'staff-1',
    });
  });

  it('relocates the diner notice after the commit', async () => {
    await move();

    expect(relocate).toHaveBeenCalledWith(
      SOURCE_TABLE,
      TARGET_TABLE,
      'session-1',
    );
  });

  it('does not fail the response when relocating the notice fails', async () => {
    relocate.mockRejectedValue(new Error('cache down'));

    await expect(move()).resolves.toMatchObject({ moved: true });
  });

  it('locks the bill first and never takes a table row lock before the session update', async () => {
    await move();

    const updateOrder = tx.tableSession.update.mock.invocationCallOrder[0];

    expect(lockBillMock).toHaveBeenCalledWith(tx, 'bill-1');
    expect(lockBillMock.mock.invocationCallOrder[0]).toBeLessThan(
      tx.tableSession.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
    expect(lockBillMock.mock.invocationCallOrder[0]).toBeLessThan(updateOrder);
    expect(tx.table.update.mock.invocationCallOrder[0]).toBeGreaterThan(
      updateOrder,
    );
    expect(tx.table.findUniqueOrThrow).toHaveBeenCalledTimes(1);
  });

  it('updates the two tables in ascending id order', async () => {
    await move();

    expect(
      tx.table.update.mock.calls.map(
        ([args]: [{ where: { id: string } }]) => args.where.id,
      ),
    ).toEqual([SOURCE_TABLE, TARGET_TABLE]);
  });

  it('moves a session without a bill without locking', async () => {
    sessionFindUnique.mockResolvedValue(sessionRow({ bill: null }));

    await expect(move()).resolves.toMatchObject({ moved: true });
    expect(lockBillMock).not.toHaveBeenCalled();
  });

  it('moves a PAYMENT_COMPLETED session', async () => {
    sessionFindUnique.mockResolvedValue(
      sessionRow({ status: TableSessionStatus.PAYMENT_COMPLETED }),
    );
    tx.tableSession.findUniqueOrThrow.mockResolvedValue(
      sessionRow({ status: TableSessionStatus.PAYMENT_COMPLETED }),
    );

    await expect(move()).resolves.toMatchObject({ moved: true });
  });

  it('uses a ghost OCCUPIED table that has no active session', async () => {
    tableFindFirst.mockResolvedValue(
      targetRow({ status: TableStatus.OCCUPIED }),
    );

    await expect(move()).resolves.toMatchObject({ moved: true });
  });

  it('answers 404 TABLE_SESSION_NOT_FOUND for an unknown session', async () => {
    sessionFindUnique.mockResolvedValue(null);

    const error = await failure(move());

    expect(error).toBeInstanceOf(NotFoundException);
    expect(codeOf(error)).toBe('TABLE_SESSION_NOT_FOUND');
  });

  it('rejects without looking at the target table when the role is not allowed', async () => {
    ensureAccess.mockRejectedValue(new ForbiddenException());

    const error = await failure(move());

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(tableFindFirst).not.toHaveBeenCalled();
    expect(ensureAccess).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining(['ADMIN', 'SUPERVISOR', 'CASHIER', 'WAITER']),
    );
    expect(ensureAccess.mock.calls[0][2]).not.toContain('KITCHEN');
  });

  it('rejects counter sessions', async () => {
    sessionFindUnique.mockResolvedValue(sessionRow({ isCounter: true }));

    const error = await failure(move());

    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('COUNTER_SESSION_NOT_MOVABLE');
  });

  it.each([TableSessionStatus.CLOSED, TableSessionStatus.ABANDONED])(
    'rejects a %s session',
    async (status) => {
      sessionFindUnique.mockResolvedValue(sessionRow({ status }));

      const error = await failure(move());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('TABLE_SESSION_NOT_ACTIVE');
    },
  );

  it('answers 404 TABLE_NOT_FOUND for a table of another branch or a missing one', async () => {
    tableFindFirst.mockResolvedValue(null);

    const error = await failure(move());

    expect(error).toBeInstanceOf(NotFoundException);
    expect(codeOf(error)).toBe('TABLE_NOT_FOUND');
    expect(tableFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TARGET_TABLE, branchId: 'branch-1' },
      }),
    );
  });

  it('rejects the virtual table', async () => {
    tableFindFirst.mockResolvedValue(targetRow({ isVirtual: true }));

    expect(codeOf(await failure(move()))).toBe('TABLE_VIRTUAL');
  });

  it('rejects a disabled table before the transaction', async () => {
    tableFindFirst.mockResolvedValue(
      targetRow({ status: TableStatus.DISABLED }),
    );

    expect(codeOf(await failure(move()))).toBe('TABLE_DISABLED');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects a table disabled while waiting for the lock', async () => {
    tx.table.findUniqueOrThrow.mockResolvedValue({
      status: TableStatus.DISABLED,
    });

    expect(codeOf(await failure(move()))).toBe('TABLE_DISABLED');
    expect(tx.tableSession.update).not.toHaveBeenCalled();
  });

  it('rejects a target table with an active session', async () => {
    tableFindFirst.mockResolvedValue(
      targetRow({ tableSessions: [{ id: 'session-9' }] }),
    );

    const error = await failure(move());

    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('TABLE_OCCUPIED');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('maps the partial unique index violation to TABLE_OCCUPIED', async () => {
    tx.tableSession.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    const error = await failure(move());

    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('TABLE_OCCUPIED');
    expect(auditRecord).not.toHaveBeenCalled();
    expect(relocate).not.toHaveBeenCalled();
  });

  it('translates a deadlock into a retryable BILL_BUSY', async () => {
    tx.tableSession.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Raw query failed. Code: `40P01`',
        {
          code: 'P2010',
          clientVersion: 'test',
        },
      ),
    );

    const error = await failure(move());

    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('BILL_BUSY');
  });

  it.each([
    OrderStatus.DRAFT,
    OrderStatus.AWAITING_PAYMENT,
    OrderStatus.PAYMENT_FAILED,
  ])('rejects while a QR order is %s', async () => {
    tx.order.count.mockResolvedValue(1);

    const error = await failure(move());

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({
      code: 'SESSION_HAS_PENDING_QR_PAYMENT',
      orderCount: 1,
    });
    expect(tx.tableSession.update).not.toHaveBeenCalled();
    expect(tx.order.count).toHaveBeenCalledWith({
      where: {
        tableSessionId: 'session-1',
        status: { in: ['DRAFT', 'AWAITING_PAYMENT', 'PAYMENT_FAILED'] },
      },
    });
  });

  describe('idempotency', () => {
    it('answers moved=false without writing when the session is already on the target', async () => {
      sessionFindUnique.mockResolvedValue(
        sessionRow({ tableId: TARGET_TABLE }),
      );

      const result = await move();

      expect(result).toMatchObject({
        moved: false,
        tableId: TARGET_TABLE,
        previousTableId: TARGET_TABLE,
      });
      expect(transaction).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it('answers moved=false when another request moved it to the target during the lock wait', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue(
        sessionRow({ tableId: TARGET_TABLE }),
      );

      const result = await move();

      expect(result.moved).toBe(false);
      expect(tx.tableSession.update).not.toHaveBeenCalled();
      expect(tx.table.update).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
      expect(relocate).not.toHaveBeenCalled();
    });

    it('answers 409 TABLE_SESSION_TABLE_CHANGED when somebody else moved it elsewhere', async () => {
      sessionFindUnique.mockResolvedValue(sessionRow({ tableId: OTHER_TABLE }));

      const error = await failure(move());

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({
        code: 'TABLE_SESSION_TABLE_CHANGED',
        currentTableId: OTHER_TABLE,
      });
      expect(transaction).not.toHaveBeenCalled();
    });

    it('detects the same change inside the transaction', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue(
        sessionRow({ tableId: OTHER_TABLE }),
      );

      const error = await failure(move());

      expect(error.getResponse()).toMatchObject({
        code: 'TABLE_SESSION_TABLE_CHANGED',
        currentTableId: OTHER_TABLE,
      });
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });

    it('moves without expectedTableId even if the session is elsewhere', async () => {
      sessionFindUnique.mockResolvedValue(sessionRow({ tableId: OTHER_TABLE }));
      tx.tableSession.findUniqueOrThrow.mockResolvedValue(
        sessionRow({ tableId: OTHER_TABLE }),
      );

      await expect(move({ expectedTableId: undefined })).resolves.toMatchObject(
        { moved: true, previousTableId: OTHER_TABLE },
      );
    });

    it('rejects a session closed while waiting for the lock', async () => {
      tx.tableSession.findUniqueOrThrow.mockResolvedValue(
        sessionRow({ status: TableSessionStatus.CLOSED }),
      );

      expect(codeOf(await failure(move()))).toBe('TABLE_SESSION_NOT_ACTIVE');
      expect(tx.tableSession.update).not.toHaveBeenCalled();
    });
  });
});
