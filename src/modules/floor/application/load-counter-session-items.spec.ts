import { Prisma, TableSessionStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { loadCounterSessionItems } from './load-counter-session-items';

describe('loadCounterSessionItems', () => {
  const findMany = jest.fn();
  const prisma = { tableSession: { findMany } } as unknown as PrismaService;

  beforeEach(() => {
    jest.resetAllMocks();
  });

  function session(overrides: object = {}) {
    return {
      id: 's1',
      ticketNumber: 3,
      customerLabel: 'Ana',
      status: TableSessionStatus.OPEN,
      openedByStaffUserId: 'staff-1',
      openedAt: new Date('2026-08-01T10:00:00.000Z'),
      bill: {
        id: 'b1',
        status: 'OPEN',
        discountAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('4500'),
        remainingAmount: new Prisma.Decimal('1000'),
        terminalCharges: [{ id: 'charge-9' }],
      },
      orders: [
        {
          id: 'o1',
          status: 'READY',
          updatedAt: new Date('2026-08-01T10:05:00.000Z'),
        },
        {
          id: 'o2',
          status: 'READY',
          updatedAt: new Date('2026-08-01T10:09:00.000Z'),
        },
        {
          id: 'o3',
          status: 'CANCELLED',
          updatedAt: new Date('2026-08-01T10:20:00.000Z'),
        },
      ],
      ...overrides,
    };
  }

  it('runs one join query scoped to the branch, counter sessions with a bill and a stable order', async () => {
    findMany.mockResolvedValue([]);

    await loadCounterSessionItems(prisma, { branchId: 'branch-1' });

    expect(findMany).toHaveBeenCalledTimes(1);
    const args = (
      findMany.mock.calls[0] as [
        {
          relationLoadStrategy: string;
          where: object;
          orderBy: object;
          select: { bill: { select: { terminalCharges: object } } };
        },
      ]
    )[0];
    expect(args.relationLoadStrategy).toBe('join');
    expect(args.where).toMatchObject({
      branchId: 'branch-1',
      isCounter: true,
      bill: { isNot: null },
    });
    expect(args.where).not.toHaveProperty('openedByStaffUserId');
    expect(args.orderBy).toEqual([{ openedAt: 'asc' }, { id: 'asc' }]);
    expect(args.select.bill.select.terminalCharges).toMatchObject({
      take: 1,
      orderBy: { createdAt: 'desc' },
      where: { status: { in: ['PENDING', 'SENT', 'UNKNOWN'] } },
    });
  });

  it('adds the opener filter only when given', async () => {
    findMany.mockResolvedValue([]);

    await loadCounterSessionItems(prisma, {
      branchId: 'branch-1',
      openedByStaffUserId: 'staff-9',
    });

    expect(
      (findMany.mock.calls[0] as [{ where: object }])[0].where,
    ).toMatchObject({ openedByStaffUserId: 'staff-9' });
  });

  it('maps paid, readiness, the latest ready time and the active charge', async () => {
    findMany.mockResolvedValue([session()]);

    const [item] = await loadCounterSessionItems(prisma, {
      branchId: 'branch-1',
    });

    expect(item).toEqual({
      tableSessionId: 's1',
      billId: 'b1',
      activeTerminalChargeId: 'charge-9',
      ticketNumber: 3,
      customerLabel: 'Ana',
      status: TableSessionStatus.OPEN,
      openedByStaffUserId: 'staff-1',
      openedAt: '2026-08-01T10:00:00.000Z',
      bill: {
        status: 'OPEN',
        discount: '0',
        total: '4500',
        paid: '3500',
        remaining: '1000',
      },
      orders: [
        { orderId: 'o1', status: 'READY' },
        { orderId: 'o2', status: 'READY' },
        { orderId: 'o3', status: 'CANCELLED' },
      ],
      readiness: 'READY',
      readyAt: '2026-08-01T10:09:00.000Z',
    });
  });

  it('returns a null charge and no readyAt when not ready', async () => {
    findMany.mockResolvedValue([
      session({
        orders: [
          {
            id: 'o1',
            status: 'IN_PREPARATION',
            updatedAt: new Date('2026-08-01T10:05:00.000Z'),
          },
        ],
        bill: {
          id: 'b1',
          status: 'OPEN',
          discountAmount: new Prisma.Decimal('0'),
          totalAmount: new Prisma.Decimal('1000'),
          remainingAmount: new Prisma.Decimal('1000'),
          terminalCharges: [],
        },
      }),
    ]);

    const [item] = await loadCounterSessionItems(prisma, {
      branchId: 'branch-1',
    });

    expect(item.activeTerminalChargeId).toBeNull();
    expect(item.readiness).toBe('PREPARING');
    expect(item).not.toHaveProperty('readyAt');
  });
});
