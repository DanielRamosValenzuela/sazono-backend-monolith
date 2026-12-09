import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BillStatus, Prisma, Role, TableSessionStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { GetCurrentBillService } from './get-current-bill.service';
import { allocateBillNumber } from './allocate-bill-number';
import { LoginProfileType } from '../../auth/dto/login.dto';

jest.mock('./allocate-bill-number', () => ({
  allocateBillNumber: jest.fn().mockResolvedValue(7),
}));

describe('GetCurrentBillService', () => {
  const findUniqueMock = jest.fn();
  const createBillMock = jest.fn<
    Promise<{
      id: string;
      tableSessionId: string;
      branchId: string;
      status: BillStatus;
      subtotalAmount: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      tipAmount: Prisma.Decimal;
      totalAmount: Prisma.Decimal;
      remainingAmount: Prisma.Decimal;
      discountAmount: Prisma.Decimal;
      openedAt: Date;
      closedAt: Date | null;
      closeReason: string | null;
    }>,
    [unknown]
  >();
  const prisma = {
    tableSession: {
      findUnique: findUniqueMock,
    },
    bill: {
      create: createBillMock,
    },
    $transaction: (callback: (tx: unknown) => unknown) =>
      callback({ bill: { create: createBillMock } }),
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  let service: GetCurrentBillService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetCurrentBillService(prisma, BranchAccessService);
  });

  it('returns the current bill for an active session', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: {
        id: 'bill-1',
        tableSessionId: 'session-1',
        branchId: 'branch-1',
        status: BillStatus.OPEN,
        subtotalAmount: new Prisma.Decimal('10000'),
        taxAmount: new Prisma.Decimal('0'),
        tipAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('10000'),
        remainingAmount: new Prisma.Decimal('10000'),
        discountAmount: new Prisma.Decimal('0'),
        openedAt: new Date('2026-07-03T12:00:00.000Z'),
        closedAt: null,
        closeReason: null,
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.CASHIER],
    });

    const result = await service.execute(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      },
      'session-1',
    );

    expect(createBillMock).not.toHaveBeenCalled();
    expect(result.billId).toBe('bill-1');
    expect(result.remainingAmount).toBe('10000');
  });

  it('creates a missing bill for a legacy active session', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'session-legacy',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: null,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    createBillMock.mockResolvedValue({
      id: 'bill-created',
      tableSessionId: 'session-legacy',
      branchId: 'branch-1',
      status: BillStatus.OPEN,
      subtotalAmount: new Prisma.Decimal('0'),
      taxAmount: new Prisma.Decimal('0'),
      tipAmount: new Prisma.Decimal('0'),
      totalAmount: new Prisma.Decimal('0'),
      remainingAmount: new Prisma.Decimal('0'),
      discountAmount: new Prisma.Decimal('0'),
      openedAt: new Date('2026-07-03T12:00:00.000Z'),
      closedAt: null,
      closeReason: null,
    });

    const result = await service.execute(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      },
      'session-legacy',
    );

    const createBillArgs = createBillMock.mock.calls[0]?.[0] as {
      data: {
        tableSessionId: string;
        branchId: string;
        number: number;
        status: BillStatus;
      };
    };

    expect(createBillArgs.data.tableSessionId).toBe('session-legacy');
    expect(createBillArgs.data.branchId).toBe('branch-1');
    expect(createBillArgs.data.number).toBe(7);
    expect(createBillArgs.data.status).toBe(BillStatus.OPEN);
    expect(result.billId).toBe('bill-created');
  });

  it('answers 404 when the session does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(
        {
          sub: 'auth-1',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-1',
          restaurantId: 'restaurant-1',
        },
        'missing-session',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ensureAccessMock).not.toHaveBeenCalled();
  });

  it('rejects a closed session without an operational bill', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'session-closed',
      branchId: 'branch-1',
      status: TableSessionStatus.CLOSED,
      bill: null,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });

    await expect(
      service.execute(
        {
          sub: 'auth-1',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-1',
          restaurantId: 'restaurant-1',
        },
        'session-closed',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('support impersonation', () => {
    const supportUser = {
      sub: 'auth-admin-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'session-imp',
      restaurantId: 'restaurant-1',
      sid: 'session-imp',
      imp: { sessionId: 'session-imp', platformAdminId: 'admin-1' },
    };

    beforeEach(() => {
      ensureAccessMock.mockResolvedValue({
        staffUserId: '00000000-0000-0000-0000-000000000000',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        roles: [Role.ADMIN],
      });
    });

    it('never creates a bill for an open session without one', async () => {
      findUniqueMock.mockResolvedValue({
        id: 'session-legacy',
        branchId: 'branch-1',
        status: TableSessionStatus.OPEN,
        bill: null,
      });

      const failure = service.execute(supportUser, 'session-legacy');

      await expect(failure).rejects.toBeInstanceOf(BadRequestException);
      await expect(failure).rejects.toMatchObject({
        response: { code: 'BILL_NOT_AVAILABLE' },
      });

      expect(createBillMock).not.toHaveBeenCalled();
      expect(allocateBillNumber).not.toHaveBeenCalled();
    });

    it('returns the existing bill and writes nothing', async () => {
      findUniqueMock.mockResolvedValue({
        id: 'session-1',
        branchId: 'branch-1',
        status: TableSessionStatus.OPEN,
        bill: {
          id: 'bill-1',
          tableSessionId: 'session-1',
          branchId: 'branch-1',
          status: BillStatus.PARTIALLY_PAID,
          subtotalAmount: new Prisma.Decimal('10000'),
          taxAmount: new Prisma.Decimal('1597'),
          tipAmount: new Prisma.Decimal('0'),
          totalAmount: new Prisma.Decimal('10000'),
          remainingAmount: new Prisma.Decimal('4000'),
          discountAmount: new Prisma.Decimal('0'),
          openedAt: new Date('2026-07-03T12:00:00.000Z'),
          closedAt: null,
          closeReason: null,
          billSplits: [
            {
              id: 'split-1',
              status: 'PARTIALLY_PAID',
              splitMode: 'EQUAL',
              createdBySource: 'STAFF',
              participants: [{ status: 'PAID' }, { status: 'PENDING' }],
            },
          ],
        },
      });

      const result = await service.execute(supportUser, 'session-1');

      expect(result.billId).toBe('bill-1');
      expect(result.remainingAmount).toBe('4000');
      expect(result.activeSplit).toMatchObject({
        participantCount: 2,
        paidCount: 1,
      });
      expect(createBillMock).not.toHaveBeenCalled();
      expect(allocateBillNumber).not.toHaveBeenCalled();
    });
  });

  describe('activeSplit', () => {
    const staffUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
    };

    const sessionWithBill = (
      status: BillStatus,
      billSplits: Array<{
        id: string;
        status: string;
        splitMode: string;
        createdBySource: string;
        participants: Array<{ status: string }>;
      }>,
    ) => ({
      id: 'session-1',
      branchId: 'branch-1',
      status: TableSessionStatus.OPEN,
      bill: {
        id: 'bill-1',
        tableSessionId: 'session-1',
        branchId: 'branch-1',
        status,
        subtotalAmount: new Prisma.Decimal('9000'),
        taxAmount: new Prisma.Decimal('0'),
        tipAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('9000'),
        remainingAmount: new Prisma.Decimal('9000'),
        discountAmount: new Prisma.Decimal('0'),
        openedAt: new Date('2026-07-03T12:00:00.000Z'),
        closedAt: null,
        closeReason: null,
        billSplits,
      },
    });

    beforeEach(() => {
      ensureAccessMock.mockResolvedValue({
        staffUserId: 'staff-1',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        roles: [Role.WAITER],
      });
    });

    it('returns the active split summary for a waiter', async () => {
      findUniqueMock.mockResolvedValue(
        sessionWithBill(BillStatus.PARTIALLY_PAID, [
          {
            id: 'split-1',
            status: 'PARTIALLY_PAID',
            splitMode: 'BY_ITEM',
            createdBySource: 'DINER',
            participants: [{ status: 'PAID' }, { status: 'PENDING' }],
          },
        ]),
      );

      const result = await service.execute(staffUser, 'session-1');

      expect(result.activeSplit).toEqual({
        billSplitId: 'split-1',
        status: 'PARTIALLY_PAID',
        splitMode: 'BY_ITEM',
        createdBySource: 'DINER',
        participantCount: 2,
        paidCount: 1,
      });
    });

    it('returns null without an active split', async () => {
      findUniqueMock.mockResolvedValue(sessionWithBill(BillStatus.OPEN, []));

      const result = await service.execute(staffUser, 'session-1');

      expect(result.activeSplit).toBeNull();
    });

    it('returns null for a paid bill that still has an orphan split', async () => {
      findUniqueMock.mockResolvedValue(
        sessionWithBill(BillStatus.PAID, [
          {
            id: 'split-1',
            status: 'OPEN',
            splitMode: 'BY_AMOUNT',
            createdBySource: 'STAFF',
            participants: [{ status: 'PENDING' }],
          },
        ]),
      );

      const result = await service.execute(staffUser, 'session-1');

      expect(result.activeSplit).toBeNull();
    });

    it('returns a null summary for a lazily created bill', async () => {
      findUniqueMock.mockResolvedValue({
        id: 'session-legacy',
        branchId: 'branch-1',
        status: TableSessionStatus.OPEN,
        bill: null,
      });
      createBillMock.mockResolvedValue({
        id: 'bill-created',
        tableSessionId: 'session-legacy',
        branchId: 'branch-1',
        status: BillStatus.OPEN,
        subtotalAmount: new Prisma.Decimal('0'),
        taxAmount: new Prisma.Decimal('0'),
        tipAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('0'),
        remainingAmount: new Prisma.Decimal('0'),
        discountAmount: new Prisma.Decimal('0'),
        openedAt: new Date('2026-07-03T12:00:00.000Z'),
        closedAt: null,
        closeReason: null,
      });

      const result = await service.execute(staffUser, 'session-legacy');

      expect(result.activeSplit).toBeNull();
    });

    it('loads the session, the bill and the split in one joined query', async () => {
      findUniqueMock.mockResolvedValue(sessionWithBill(BillStatus.OPEN, []));

      await service.execute(staffUser, 'session-1');

      expect(findUniqueMock).toHaveBeenCalledTimes(1);
      expect(findUniqueMock.mock.calls[0][0]).toMatchObject({
        relationLoadStrategy: 'join',
        include: {
          bill: { include: { billSplits: { take: 1 } } },
        },
      });
    });
  });
});
