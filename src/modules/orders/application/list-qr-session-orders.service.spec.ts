import { NotFoundException } from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListQrSessionOrdersService } from './list-qr-session-orders.service';

describe('ListQrSessionOrdersService', () => {
  const sessionFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const prisma = {
    tableSession: { findFirst: sessionFindFirstMock },
    table: { findFirst: tableFindFirstMock },
  } as unknown as PrismaService;

  let service: ListQrSessionOrdersService;

  const order = (id: string, status: OrderStatus) => ({
    id,
    status,
    createdAt: new Date('2026-07-07T12:00:00.000Z'),
    orderItems: [
      {
        id: `${id}-item`,
        nameSnapshot: 'Pisco Sour',
        priceSnapshot: new Prisma.Decimal(5900),
        quantity: 2,
        status: OrderItemStatus.PENDING,
        modifiers: [],
      },
    ],
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListQrSessionOrdersService(prisma);
  });

  it('throws NotFoundException for an unknown, virtual or disabled table', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue(null);

    await expect(service.execute('bad-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns an empty list when the table has no active session', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    await expect(service.execute('qr-token')).resolves.toEqual([]);
  });

  it('returns every order of an open session mapped for the diner', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      orders: [
        order('order-1', OrderStatus.AWAITING_PAYMENT),
        order('order-2', OrderStatus.DELIVERED),
      ],
    });

    const result = await service.execute('qr-token');

    expect(result.map((entry) => entry.orderId)).toEqual([
      'order-1',
      'order-2',
    ]);
    expect(result[0].orderTotalAmount).toBe('11800');
  });

  it('hides the history of a paid session once everything was delivered or cancelled', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      orders: [
        order('order-1', OrderStatus.DELIVERED),
        order('order-2', OrderStatus.CANCELLED),
      ],
    });

    await expect(service.execute('qr-token')).resolves.toEqual([]);
  });

  it('keeps the orders of a paid session while one is still in the kitchen', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      orders: [
        order('order-1', OrderStatus.DELIVERED),
        order('order-2', OrderStatus.IN_PREPARATION),
      ],
    });

    const result = await service.execute('qr-token');

    expect(result).toHaveLength(2);
  });
});
