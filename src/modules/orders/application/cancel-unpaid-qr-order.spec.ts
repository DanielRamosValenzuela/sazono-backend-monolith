import type { Prisma } from '@prisma/client';
import {
  BillStatus,
  OrderStatus,
  Prisma as PrismaNamespace,
  TableSessionOpenedBySource,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { cancelUnpaidQrOrder } from './cancel-unpaid-qr-order';

describe('cancelUnpaidQrOrder', () => {
  const now = new Date('2026-12-03T15:00:00.000Z');
  const order = {
    id: 'order-1',
    billId: 'bill-1',
    tableSessionId: 'session-1',
  };

  const queryRawMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const orderUpdateManyMock = jest.fn();
  const orderItemUpdateManyMock = jest.fn();
  const orderCountMock = jest.fn();
  const sessionFindUniqueMock = jest.fn();
  const sessionUpdateMock = jest.fn();
  const billUpdateMock = jest.fn();
  const tableUpdateMock = jest.fn();

  const tx = {
    $queryRaw: queryRawMock,
    paymentAttempt: { findFirst: attemptFindFirstMock },
    order: { updateMany: orderUpdateManyMock, count: orderCountMock },
    orderItem: { updateMany: orderItemUpdateManyMock },
    tableSession: {
      findUnique: sessionFindUniqueMock,
      update: sessionUpdateMock,
    },
    bill: { update: billUpdateMock },
    table: { update: tableUpdateMock },
  } as unknown as Prisma.TransactionClient;

  const emptyQrSession = (overrides: Record<string, unknown> = {}) => ({
    id: 'session-1',
    tableId: 'table-1',
    status: TableSessionStatus.OPEN,
    isCounter: false,
    openedBySource: TableSessionOpenedBySource.QR,
    bill: {
      id: 'bill-1',
      status: BillStatus.OPEN,
      totalAmount: new PrismaNamespace.Decimal(0),
    },
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    queryRawMock.mockResolvedValue([]);
    attemptFindFirstMock.mockResolvedValue(null);
    orderUpdateManyMock.mockResolvedValue({ count: 1 });
    sessionFindUniqueMock.mockResolvedValue(emptyQrSession());
    orderCountMock.mockResolvedValue(0);
  });

  it('locks the bill first and cancels the unpaid order and its items', async () => {
    await expect(cancelUnpaidQrOrder(tx, order, 'motivo', now)).resolves.toBe(
      'CANCELLED',
    );

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(orderUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: 'order-1',
        status: {
          in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
        },
      },
      data: { status: OrderStatus.CANCELLED },
    });
    expect(orderItemUpdateManyMock).toHaveBeenCalledWith({
      where: { orderId: 'order-1' },
      data: { status: 'CANCELLED' },
    });
  });

  it('releases the table when the QR session has nothing else left', async () => {
    await cancelUnpaidQrOrder(tx, order, 'motivo', now);

    expect(sessionUpdateMock).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: {
        status: TableSessionStatus.CLOSED,
        closeReason: 'motivo',
        closedAt: now,
      },
    });
    expect(billUpdateMock).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: { status: BillStatus.VOID, closeReason: 'motivo', closedAt: now },
    });
    expect(tableUpdateMock).toHaveBeenCalledWith({
      where: { id: 'table-1' },
      data: { status: TableStatus.AVAILABLE },
    });
  });

  it('keeps the session when another order is still alive', async () => {
    orderCountMock.mockResolvedValue(1);

    await expect(cancelUnpaidQrOrder(tx, order, 'motivo', now)).resolves.toBe(
      'CANCELLED',
    );
    expect(sessionUpdateMock).not.toHaveBeenCalled();
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('keeps sessions opened by staff, paid bills and counter sessions', async () => {
    const keepers = [
      emptyQrSession({ openedBySource: TableSessionOpenedBySource.WAITER }),
      emptyQrSession({ isCounter: true }),
      emptyQrSession({
        bill: {
          id: 'bill-1',
          status: BillStatus.OPEN,
          totalAmount: new PrismaNamespace.Decimal(5000),
        },
      }),
      emptyQrSession({ status: TableSessionStatus.PAYMENT_COMPLETED }),
    ];

    for (const session of keepers) {
      sessionFindUniqueMock.mockResolvedValue(session);
      await cancelUnpaidQrOrder(tx, order, 'motivo', now);
    }

    expect(sessionUpdateMock).not.toHaveBeenCalled();
    expect(billUpdateMock).not.toHaveBeenCalled();
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('does nothing when the order is no longer unpaid', async () => {
    orderUpdateManyMock.mockResolvedValue({ count: 0 });

    await expect(cancelUnpaidQrOrder(tx, order, 'motivo', now)).resolves.toBe(
      'NOT_UNPAID',
    );
    expect(orderItemUpdateManyMock).not.toHaveBeenCalled();
    expect(sessionFindUniqueMock).not.toHaveBeenCalled();
  });

  it('refuses while a recent payment attempt is still pending', async () => {
    attemptFindFirstMock.mockResolvedValue({ id: 'attempt-1' });

    await expect(cancelUnpaidQrOrder(tx, order, 'motivo', now)).resolves.toBe(
      'PAYMENT_IN_PROGRESS',
    );
    expect(orderUpdateManyMock).not.toHaveBeenCalled();
    expect(attemptFindFirstMock.mock.calls[0][0]).toMatchObject({
      where: {
        orderId: 'order-1',
        status: 'PENDING',
        createdAt: { gt: new Date('2026-12-03T14:00:00.000Z') },
      },
    });
  });
});
