import { BillStatus, Prisma, Role, TableSessionStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { ListBranchOpenBillsService } from './list-branch-open-bills.service';

describe('ListBranchOpenBillsService', () => {
  const findManyMock = jest.fn();
  const prisma = {
    tableSession: {
      findMany: findManyMock,
    },
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  let service: ListBranchOpenBillsService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListBranchOpenBillsService(prisma, BranchAccessService);
  });

  it('returns one row per active session that already has a bill', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.CASHIER],
    });
    findManyMock.mockResolvedValue([
      {
        id: 'session-1',
        isCounter: false,
        ticketNumber: null,
        customerLabel: null,
        status: TableSessionStatus.OPEN,
        openedAt: new Date('2026-07-08T12:00:00.000Z'),
        table: { id: 'table-1', code: 'M01', name: 'Mesa 1' },
        bill: {
          id: 'bill-1',
          totalAmount: new Prisma.Decimal('11800'),
          remainingAmount: new Prisma.Decimal('11800'),
          discountAmount: new Prisma.Decimal('0'),
        },
      },
      {
        id: 'session-2',
        status: TableSessionStatus.PAYMENT_COMPLETED,
        openedAt: new Date('2026-07-08T12:10:00.000Z'),
        table: { id: 'table-2', code: 'M02', name: 'Mesa 2' },
        bill: null,
      },
    ]);

    const result = await service.execute(authUser, 'branch-1');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      tableId: 'table-1',
      tableCode: 'M01',
      isCounter: false,
      ticketNumber: null,
      customerLabel: null,
      billId: 'bill-1',
      totalAmount: '11800',
      remainingAmount: '11800',
      discountAmount: '0',
    });
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining([Role.ADMIN, Role.SUPERVISOR, Role.CASHIER]),
    );
  });

  it('returns an empty list when there are no active sessions', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
    findManyMock.mockResolvedValue([]);

    const result = await service.execute(authUser, 'branch-1');

    expect(result).toEqual([]);
  });

  it('exposes counter sessions with the MOSTRADOR fallback code', async () => {
    ensureAccessMock.mockResolvedValue({ roles: [Role.CASHIER] });
    findManyMock.mockResolvedValue([
      {
        id: 'session-3',
        isCounter: true,
        ticketNumber: 12,
        customerLabel: 'Ana',
        status: TableSessionStatus.OPEN,
        openedAt: new Date('2026-07-08T12:00:00.000Z'),
        table: { id: 'table-v', code: 'MOSTRADOR-X', name: 'Mesa virtual' },
        bill: {
          id: 'bill-3',
          totalAmount: new Prisma.Decimal('3000'),
          remainingAmount: new Prisma.Decimal('0'),
          discountAmount: new Prisma.Decimal('0'),
        },
      },
    ]);

    const result = await service.execute(authUser, 'branch-1');

    expect(result[0]).toMatchObject({
      tableCode: 'MOSTRADOR',
      isCounter: true,
      ticketNumber: 12,
      customerLabel: 'Ana',
    });
  });

  describe('activeSplit', () => {
    const summaryRecord = (
      overrides: Record<string, unknown> = {},
      participants: string[] = ['PAID', 'PENDING', 'PENDING'],
    ) => ({
      id: 'split-1',
      status: 'PARTIALLY_PAID',
      splitMode: 'BY_AMOUNT',
      createdBySource: 'DINER',
      participants: participants.map((status) => ({ status })),
      ...overrides,
    });

    const sessionWith = (
      billStatus: BillStatus,
      billSplits: Array<ReturnType<typeof summaryRecord>>,
    ) => ({
      id: 'session-1',
      isCounter: false,
      ticketNumber: null,
      customerLabel: null,
      status: TableSessionStatus.OPEN,
      openedAt: new Date('2026-07-08T12:00:00.000Z'),
      table: { id: 'table-1', code: 'M01', name: 'Mesa 1' },
      bill: {
        id: 'bill-1',
        status: billStatus,
        totalAmount: new Prisma.Decimal('9000'),
        remainingAmount: new Prisma.Decimal('9000'),
        discountAmount: new Prisma.Decimal('0'),
        billSplits,
      },
    });

    beforeEach(() => {
      ensureAccessMock.mockResolvedValue({ roles: [Role.CASHIER] });
    });

    it('summarizes the active split created by a diner', async () => {
      findManyMock.mockResolvedValue([
        sessionWith(BillStatus.PARTIALLY_PAID, [summaryRecord()]),
      ]);

      const result = await service.execute(authUser, 'branch-1');

      expect(result[0].activeSplit).toEqual({
        billSplitId: 'split-1',
        status: 'PARTIALLY_PAID',
        splitMode: 'BY_AMOUNT',
        createdBySource: 'DINER',
        participantCount: 3,
        paidCount: 1,
      });
    });

    it('returns null when the bill has no active split', async () => {
      findManyMock.mockResolvedValue([sessionWith(BillStatus.OPEN, [])]);

      const result = await service.execute(authUser, 'branch-1');

      expect(result[0].activeSplit).toBeNull();
    });

    it('hides an orphan split on a bill that no longer accepts payments', async () => {
      findManyMock.mockResolvedValue([
        sessionWith(BillStatus.PAID, [summaryRecord({ status: 'OPEN' })]),
      ]);

      const result = await service.execute(authUser, 'branch-1');

      expect(result[0].activeSplit).toBeNull();
    });

    it('loads the bill, the table and the split in a single joined query', async () => {
      findManyMock.mockResolvedValue([]);

      await service.execute(authUser, 'branch-1');

      expect(findManyMock).toHaveBeenCalledTimes(1);
      const args = findManyMock.mock.calls[0][0] as {
        relationLoadStrategy: string;
        include: {
          bill: {
            include: {
              billSplits: { take: number; select: Record<string, unknown> };
            };
          };
        };
      };

      expect(args.relationLoadStrategy).toBe('join');
      expect(args.include.bill.include.billSplits.take).toBe(1);
      expect(args.include.bill.include.billSplits.select).toMatchObject({
        participants: { select: { status: true } },
      });
    });
  });
});
