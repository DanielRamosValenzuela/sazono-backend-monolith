import { OrderSource, OrderStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { cancelUnpaidQrOrder } from './cancel-unpaid-qr-order';
import { ExpireUnpaidQrOrdersService } from './expire-unpaid-qr-orders.service';

jest.mock('./cancel-unpaid-qr-order', () => ({
  ...jest.requireActual<object>('./cancel-unpaid-qr-order'),
  cancelUnpaidQrOrder: jest.fn(),
}));

describe('ExpireUnpaidQrOrdersService', () => {
  const now = new Date('2026-12-03T15:00:00.000Z');
  const orderFindManyMock = jest.fn();
  const transactionMock = jest.fn();
  const cancelMock = jest.mocked(cancelUnpaidQrOrder);
  const prisma = {
    order: { findMany: orderFindManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  let service: ExpireUnpaidQrOrdersService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new ExpireUnpaidQrOrdersService(prisma);
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback({}),
    );
  });

  it('only looks at unpaid QR orders that were idle for 30 minutes', async () => {
    orderFindManyMock.mockResolvedValue([]);

    await expect(service.execute(now)).resolves.toBe(0);

    expect(orderFindManyMock.mock.calls[0][0]).toMatchObject({
      where: {
        source: OrderSource.QR,
        status: {
          in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
        },
        updatedAt: { lt: new Date('2026-12-03T14:30:00.000Z') },
      },
    });
  });

  it('counts only the orders that were really cancelled', async () => {
    const stale = ['a', 'b', 'c'].map((id) => ({
      id,
      billId: `bill-${id}`,
      tableSessionId: `session-${id}`,
    }));
    orderFindManyMock.mockResolvedValue(stale);
    cancelMock
      .mockResolvedValueOnce('CANCELLED')
      .mockResolvedValueOnce('PAYMENT_IN_PROGRESS')
      .mockResolvedValueOnce('NOT_UNPAID');

    await expect(service.execute(now)).resolves.toBe(1);

    expect(cancelMock).toHaveBeenCalledTimes(3);
    expect(cancelMock.mock.calls[0][2]).toBe('qr-order-expired');
  });
});
