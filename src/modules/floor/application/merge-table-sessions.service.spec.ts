import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  OrderStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { PAYMENT_IN_PROGRESS_WINDOW_MS } from '../../billing/application/bill-discount-support';
import type { BillContext } from '../../billing/application/lock-bill-context';
import { mergeBillInto } from '../../billing/application/merge-bills';
import { retargetStationTicketPrints } from '../../printing/application/retarget-station-ticket-print';
import { MergeTableSessionsService } from './merge-table-sessions.service';
import type { TableAssistanceService } from './table-assistance.service';

const contexts = new Map<string, BillContext>();
const lockBillContextMock = jest.fn((_tx: unknown, id: string) =>
  Promise.resolve(contexts.get(id) as BillContext),
);

jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (tx: unknown, id: string): unknown =>
    lockBillContextMock(tx, id),
}));
jest.mock('../../billing/application/merge-bills', () => ({
  mergeBillInto: jest.fn(),
}));
jest.mock('../../printing/application/retarget-station-ticket-print', () => ({
  retargetStationTicketPrints: jest.fn().mockResolvedValue(undefined),
}));

const mergeBillMock = jest.mocked(mergeBillInto);
const retargetMock = jest.mocked(retargetStationTicketPrints);

const decimal = (value: number) => new Prisma.Decimal(value);
const NOW = new Date('2026-12-04T20:00:00.000Z');

const billContext = (
  id: string,
  overrides: Partial<BillContext> = {},
): BillContext => ({
  id,
  status: BillStatus.OPEN,
  tipAmount: decimal(0),
  totalAmount: decimal(9000),
  remainingAmount: decimal(9000),
  activeChargeStatus: null,
  hasActiveDiscounts: false,
  hasActiveSplit: false,
  ...overrides,
});

const liveRow = (
  prefix: 'source' | 'target',
  status: TableSessionStatus = TableSessionStatus.OPEN,
  overrides: Record<string, unknown> = {},
) => ({
  id: `session-${prefix}`,
  status,
  tableId: `table-${prefix}`,
  table: { code: prefix === 'source' ? 'A1' : 'B2' },
  ...overrides,
});

const sessionRow = (
  prefix: 'source' | 'target',
  overrides: Record<string, unknown> = {},
) => ({
  id: `session-${prefix}`,
  tableId: `table-${prefix}`,
  branchId: 'branch-1',
  status: TableSessionStatus.OPEN,
  isCounter: false,
  guestCount: prefix === 'source' ? 2 : 3,
  bill: { id: `bill-${prefix}`, number: prefix === 'source' ? 4 : 12 },
  table: {
    id: `table-${prefix}`,
    code: prefix === 'source' ? 'A1' : 'B2',
  },
  ...overrides,
});

describe('MergeTableSessionsService', () => {
  const sessionFindMany = jest.fn();
  const transaction = jest.fn();
  const prisma = {
    tableSession: { findMany: sessionFindMany },
    $transaction: transaction,
  } as unknown as PrismaService;

  const ensureAccess = jest.fn();
  const branchAccess = { ensureAccess } as unknown as BranchAccessService;
  const auditRecord = jest.fn();
  const audit = { record: auditRecord } as unknown as AuditService;
  const discard = jest.fn();
  const assistance = { discard } as unknown as TableAssistanceService;

  const tx = {
    tableSession: { findMany: jest.fn(), update: jest.fn() },
    table: { update: jest.fn() },
    order: { findMany: jest.fn() },
    auditLog: { findFirst: jest.fn() },
    billDiscount: { updateMany: jest.fn() },
    $queryRaw: jest.fn(),
  };

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: MergeTableSessionsService;

  const merge = (target = 'session-target', source = 'session-source') =>
    service.execute(authUser, source, { targetTableSessionId: target });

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

  const nothingWritten = () => {
    expect(mergeBillMock).not.toHaveBeenCalled();
    expect(tx.tableSession.update).not.toHaveBeenCalled();
    expect(tx.table.update).not.toHaveBeenCalled();
    expect(auditRecord).not.toHaveBeenCalled();
    expect(retargetMock).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
    contexts.clear();
    contexts.set('bill-source', billContext('bill-source'));
    contexts.set('bill-target', billContext('bill-target'));
    service = new MergeTableSessionsService(
      prisma,
      branchAccess,
      audit,
      assistance,
    );
    transaction.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    sessionFindMany.mockResolvedValue([
      sessionRow('source'),
      sessionRow('target'),
    ]);
    ensureAccess.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['CASHIER'],
    });
    tx.tableSession.findMany.mockResolvedValue([
      liveRow('source'),
      liveRow('target'),
    ]);
    tx.tableSession.update.mockResolvedValue({});
    tx.table.update.mockResolvedValue({});
    tx.order.findMany.mockResolvedValue([
      {
        id: 'order-1',
        billId: 'bill-source',
        status: OrderStatus.IN_PREPARATION,
        paymentPolicy: 'POSTPAID',
        orderItems: [],
      },
    ]);
    tx.auditLog.findFirst.mockResolvedValue(null);
    tx.$queryRaw.mockResolvedValue([
      { payments: 0, pendingAttempts: 0, pendingQr: 0 },
    ]);
    mergeBillMock.mockResolvedValue({
      mergedOrderCount: 1,
      mergedItemCount: 2,
      mergedAmount: decimal(9000),
      newTotal: decimal(18000),
      newRemaining: decimal(18000),
      newStatus: BillStatus.OPEN,
    });
    discard.mockResolvedValue(undefined);
  });

  afterEach(() => jest.useRealTimers());

  it('merges the source bill into the target and answers the new totals', async () => {
    const result = await merge();

    expect(result).toEqual({
      merged: true,
      sourceTableSessionId: 'session-source',
      sourceTableId: 'table-source',
      targetTableSessionId: 'session-target',
      targetTableId: 'table-target',
      targetBillId: 'bill-target',
      mergedOrderCount: 1,
      mergedItemCount: 2,
      mergedAmount: '9000',
      bill: {
        billId: 'bill-target',
        status: BillStatus.OPEN,
        totalAmount: '18000',
        remainingAmount: '18000',
      },
    });
    expect(mergeBillMock).toHaveBeenCalledWith(tx, {
      source: contexts.get('bill-source'),
      target: contexts.get('bill-target'),
      targetSessionId: 'session-target',
      actorStaffUserId: 'staff-1',
      closeReason: 'Cuenta unida a la mesa B2 (cuenta #12)',
      now: NOW,
    });
    expect(ensureAccess.mock.calls[0][2]).toEqual([
      'ADMIN',
      'SUPERVISOR',
      'CASHIER',
    ]);
  });

  it('closes the source session, frees its table and sums the guests', async () => {
    await merge();

    expect(tx.tableSession.update).toHaveBeenCalledWith({
      where: { id: 'session-source' },
      data: {
        status: TableSessionStatus.CLOSED,
        closedByStaffUserId: 'staff-1',
        closeReason: 'Cuenta unida a la mesa B2 (cuenta #12)',
        closedAt: NOW,
      },
    });
    expect(tx.tableSession.update).toHaveBeenCalledWith({
      where: { id: 'session-target' },
      data: { guestCount: 5 },
    });
    expect(tx.table.update).toHaveBeenCalledWith({
      where: { id: 'table-source' },
      data: { status: TableStatus.AVAILABLE },
    });
  });

  it.each([
    [null, 3, 3],
    [2, null, 2],
    [null, null, null],
  ])(
    'sums guests %s + %s as %s',
    async (sourceGuests, targetGuests, expected) => {
      sessionFindMany.mockResolvedValue([
        sessionRow('source', { guestCount: sourceGuests }),
        sessionRow('target', { guestCount: targetGuests }),
      ]);

      await merge();

      expect(tx.tableSession.update).toHaveBeenCalledWith({
        where: { id: 'session-target' },
        data: { guestCount: expected },
      });
    },
  );

  it('records both audit rows and retargets the prints of the kitchen orders', async () => {
    await merge();

    expect(auditRecord).toHaveBeenCalledTimes(2);
    expect(auditRecord).toHaveBeenCalledWith(tx, {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'CASHIER',
      entityType: 'TableSession',
      action: 'TABLE_SESSIONS_MERGED',
      entityId: 'session-source',
      before: {
        tableId: 'table-source',
        tableCode: 'A1',
        billId: 'bill-source',
        billNumber: 4,
        subtotal: '9000',
      },
      after: {
        targetTableSessionId: 'session-target',
        targetTableId: 'table-target',
        targetTableCode: 'B2',
        targetBillId: 'bill-target',
        mergedOrderIds: ['order-1'],
        mergedItemCount: 2,
        mergedAmount: '9000',
      },
      reason: 'Cuenta unida a la mesa B2 (cuenta #12)',
    });
    expect(auditRecord).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'TABLE_SESSION_MERGE_RECEIVED',
        entityId: 'session-target',
        after: {
          sourceTableSessionId: 'session-source',
          sourceTableCode: 'A1',
          mergedAmount: '9000',
          newTotal: '18000',
          newRemaining: '18000',
        },
      }),
    );
    expect(retargetMock).toHaveBeenCalledWith(tx, {
      orderIds: ['order-1'],
      fromLabel: 'MESA A1',
      toLabel: 'MESA B2',
      actorStaffUserId: 'staff-1',
    });
  });

  it('discards the diner notice of the source table after the commit and survives a failure', async () => {
    await merge();

    expect(discard).toHaveBeenCalledWith('table-source', 'session-source');

    discard.mockRejectedValue(new Error('cache down'));

    await expect(merge()).resolves.toMatchObject({ merged: true });
  });

  it('never touches the discounts of the absorbed bill', async () => {
    await merge();

    expect(tx.billDiscount.updateMany).not.toHaveBeenCalled();
  });

  describe('lock order', () => {
    it.each([
      ['source first', 'bill-a', 'bill-b'],
      ['target first', 'bill-b', 'bill-a'],
    ])(
      'locks both bills by ascending id (%s)',
      async (_name, sourceBill, targetBill) => {
        contexts.clear();
        contexts.set(sourceBill, billContext(sourceBill));
        contexts.set(targetBill, billContext(targetBill));
        sessionFindMany.mockResolvedValue([
          sessionRow('source', { bill: { id: sourceBill, number: 1 } }),
          sessionRow('target', { bill: { id: targetBill, number: 2 } }),
        ]);

        await merge();

        expect(lockBillContextMock.mock.calls.map(([, id]) => id)).toEqual([
          'bill-a',
          'bill-b',
        ]);
        expect(lockBillContextMock.mock.invocationCallOrder[1]).toBeLessThan(
          tx.tableSession.findMany.mock.invocationCallOrder[0],
        );
      },
    );

    it('frees the table the source session sits in after the locks, not the one read before them', async () => {
      tx.tableSession.findMany.mockResolvedValue([
        liveRow('source', TableSessionStatus.OPEN, {
          tableId: 'table-moved-source',
          table: { code: 'C3' },
        }),
        liveRow('target', TableSessionStatus.OPEN, {
          tableId: 'table-moved-target',
          table: { code: 'D4' },
        }),
      ]);

      const result = await merge();

      expect(tx.table.update).toHaveBeenCalledTimes(1);
      expect(tx.table.update).toHaveBeenCalledWith({
        where: { id: 'table-moved-source' },
        data: { status: TableStatus.AVAILABLE },
      });
      expect(result).toMatchObject({
        sourceTableId: 'table-moved-source',
        targetTableId: 'table-moved-target',
      });
      expect(mergeBillMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          closeReason: 'Cuenta unida a la mesa D4 (cuenta #12)',
        }),
      );
      expect(retargetMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          fromLabel: 'MESA C3',
          toLabel: 'MESA D4',
        }),
      );
      expect(discard).toHaveBeenCalledWith(
        'table-moved-source',
        'session-source',
      );
    });

    it('touches the source table only after the bills are locked and merged', async () => {
      await merge();

      expect(lockBillContextMock.mock.invocationCallOrder[1]).toBeLessThan(
        mergeBillMock.mock.invocationCallOrder[0],
      );
      expect(mergeBillMock.mock.invocationCallOrder[0]).toBeLessThan(
        tx.table.update.mock.invocationCallOrder[0],
      );
    });
  });

  describe('lookup and permissions', () => {
    it('rejects the same session before querying', async () => {
      const error = await failure(merge('session-source'));

      expect(error).toBeInstanceOf(BadRequestException);
      expect(codeOf(error)).toBe('MERGE_SAME_SESSION');
      expect(sessionFindMany).not.toHaveBeenCalled();
    });

    it('rejects a waiter without looking at the state', async () => {
      ensureAccess.mockRejectedValue(new ForbiddenException());

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ForbiddenException);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('answers 404 when the source is missing', async () => {
      sessionFindMany.mockResolvedValue([sessionRow('target')]);

      const error = await failure(merge());

      expect(error).toBeInstanceOf(NotFoundException);
      expect(codeOf(error)).toBe('TABLE_SESSION_NOT_FOUND');
    });

    it('answers the same 404 when the target is missing or in another branch', async () => {
      sessionFindMany.mockResolvedValue([sessionRow('source')]);
      expect(codeOf(await failure(merge()))).toBe('TABLE_SESSION_NOT_FOUND');

      sessionFindMany.mockResolvedValue([
        sessionRow('source'),
        sessionRow('target', { branchId: 'branch-2' }),
      ]);
      const error = await failure(merge());

      expect(error).toBeInstanceOf(NotFoundException);
      expect(codeOf(error)).toBe('TABLE_SESSION_NOT_FOUND');
      expect(ensureAccess).not.toHaveBeenCalled();
    });

    it.each(['source', 'target'] as const)(
      'rejects a counter session as %s',
      async (side) => {
        sessionFindMany.mockResolvedValue([
          sessionRow('source', side === 'source' ? { isCounter: true } : {}),
          sessionRow('target', side === 'target' ? { isCounter: true } : {}),
        ]);

        const error = await failure(merge());

        expect(error).toBeInstanceOf(BadRequestException);
        expect(codeOf(error)).toBe('COUNTER_SESSION_NOT_MOVABLE');
        expect(transaction).not.toHaveBeenCalled();
      },
    );

    it.each(['source', 'target'] as const)(
      'rejects a %s without a bill',
      async (side) => {
        sessionFindMany.mockResolvedValue([
          sessionRow('source', side === 'source' ? { bill: null } : {}),
          sessionRow('target', side === 'target' ? { bill: null } : {}),
        ]);

        const error = await failure(merge());

        expect(error).toBeInstanceOf(ConflictException);
        expect(codeOf(error)).toBe('MERGE_SESSION_WITHOUT_BILL');
      },
    );
  });

  describe('session state and replay', () => {
    const closeSource = () =>
      tx.tableSession.findMany.mockResolvedValue([
        liveRow('source', TableSessionStatus.CLOSED),
        liveRow('target'),
      ]);

    it('rejects a closed source that was not merged into this target', async () => {
      closeSource();

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('TABLE_SESSION_NOT_ACTIVE');
      expect(tx.auditLog.findFirst).toHaveBeenCalledWith({
        where: {
          entityType: 'TableSession',
          entityId: 'session-source',
          action: 'TABLE_SESSIONS_MERGED',
          after: {
            path: ['targetTableSessionId'],
            equals: 'session-target',
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      nothingWritten();
    });

    it('answers merged=false without writing when the source was already merged here', async () => {
      closeSource();
      contexts.set(
        'bill-target',
        billContext('bill-target', {
          totalAmount: decimal(18000),
          remainingAmount: decimal(15000),
          status: BillStatus.PARTIALLY_PAID,
        }),
      );
      tx.auditLog.findFirst.mockResolvedValue({
        after: {
          targetTableSessionId: 'session-target',
          targetTableId: 'table-target',
          targetBillId: 'bill-target',
          mergedOrderIds: ['order-1', 'order-2'],
          mergedItemCount: 5,
          mergedAmount: '9000',
        },
      });

      const result = await merge();

      expect(result).toEqual({
        merged: false,
        sourceTableSessionId: 'session-source',
        sourceTableId: 'table-source',
        targetTableSessionId: 'session-target',
        targetTableId: 'table-target',
        targetBillId: 'bill-target',
        mergedOrderCount: 2,
        mergedItemCount: 5,
        mergedAmount: '9000',
        bill: {
          billId: 'bill-target',
          status: BillStatus.PARTIALLY_PAID,
          totalAmount: '18000',
          remainingAmount: '15000',
        },
      });
      nothingWritten();
    });

    it('rejects a retry aimed at a third session', async () => {
      closeSource();
      contexts.set('bill-third', billContext('bill-third'));
      sessionFindMany.mockResolvedValue([
        sessionRow('source'),
        sessionRow('target', {
          id: 'session-third',
          bill: { id: 'bill-third', number: 20 },
        }),
      ]);
      tx.auditLog.findFirst.mockResolvedValue(null);

      expect(codeOf(await failure(merge('session-third')))).toBe(
        'TABLE_SESSION_NOT_ACTIVE',
      );
    });

    it('rejects a closed target', async () => {
      tx.tableSession.findMany.mockResolvedValue([
        liveRow('source'),
        liveRow('target', TableSessionStatus.CLOSED),
      ]);

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('MERGE_TARGET_NOT_ACTIVE');
      nothingWritten();
    });
  });

  describe('bill rules', () => {
    const setBill = (id: string, overrides: Partial<BillContext>) =>
      contexts.set(id, billContext(id, overrides));

    it('rejects a paid target', async () => {
      setBill('bill-target', {
        status: BillStatus.PAID,
        remainingAmount: decimal(0),
      });

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('MERGE_TARGET_PAID');
      nothingWritten();
    });

    it('accepts a partially paid target', async () => {
      setBill('bill-target', {
        status: BillStatus.PARTIALLY_PAID,
        remainingAmount: decimal(6000),
      });

      await expect(merge()).resolves.toMatchObject({ merged: true });
    });

    it.each([
      ['partially paid', { status: BillStatus.PARTIALLY_PAID }],
      ['with a tip', { tipAmount: decimal(500) }],
      [
        'with a total different from the remaining',
        { remainingAmount: decimal(4000) },
      ],
    ])('rejects a source %s', async (_name, overrides) => {
      setBill('bill-source', overrides);

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('MERGE_SOURCE_HAS_PAYMENTS');
      nothingWritten();
    });

    it.each(['bill-source', 'bill-target'])(
      'rejects an active discount on %s',
      async (id) => {
        setBill(id, { hasActiveDiscounts: true });

        expect(codeOf(await failure(merge()))).toBe('MERGE_BILL_HAS_DISCOUNT');
        nothingWritten();
      },
    );

    it.each(['bill-source', 'bill-target'])(
      'rejects an active split on %s',
      async (id) => {
        setBill(id, { hasActiveSplit: true });

        expect(codeOf(await failure(merge()))).toBe('MERGE_BILL_HAS_SPLIT');
        nothingWritten();
      },
    );

    it.each(['bill-source', 'bill-target'])(
      'rejects an active terminal charge on %s',
      async (id) => {
        setBill(id, { activeChargeStatus: 'SENT' });

        expect(codeOf(await failure(merge()))).toBe('BILL_HAS_ACTIVE_CHARGE');
        nothingWritten();
      },
    );

    it('rejects when the source has any payment row', async () => {
      tx.$queryRaw.mockResolvedValue([
        { payments: 1, pendingAttempts: 0, pendingQr: 0 },
      ]);

      expect(codeOf(await failure(merge()))).toBe('MERGE_SOURCE_HAS_PAYMENTS');
      nothingWritten();
    });

    it('rejects a payment attempt pending in the last 15 minutes on either bill', async () => {
      tx.$queryRaw.mockResolvedValue([
        { payments: 0, pendingAttempts: 1, pendingQr: 0 },
      ]);

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('PAYMENT_IN_PROGRESS');
      nothingWritten();

      const query = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
      const windowStart = query.values.find(
        (value: unknown) => value instanceof Date,
      );

      expect((windowStart as Date).getTime()).toBe(
        NOW.getTime() - PAYMENT_IN_PROGRESS_WINDOW_MS,
      );
      expect(query.values).toEqual(
        expect.arrayContaining([
          'bill-source',
          'bill-target',
          'session-source',
        ]),
      );
    });

    it('rejects QR orders waiting for payment with their count', async () => {
      tx.$queryRaw.mockResolvedValue([
        { payments: 0, pendingAttempts: 0, pendingQr: 2 },
      ]);

      const error = await failure(merge());

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({
        code: 'SESSION_HAS_PENDING_QR_PAYMENT',
        orderCount: 2,
      });
      nothingWritten();
    });
  });

  it('translates a deadlock into a retryable BILL_BUSY', async () => {
    tx.tableSession.findMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Raw query failed. Code: `40P01`',
        {
          code: 'P2010',
          clientVersion: 'test',
        },
      ),
    );

    const error = await failure(merge());

    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('BILL_BUSY');
  });
});
