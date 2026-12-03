import { NotFoundException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetQrOrderPaymentStatusService } from './get-qr-order-payment-status.service';

describe('GetQrOrderPaymentStatusService', () => {
  const orderFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const paymentAttemptFindFirstMock = jest.fn();

  const prisma = {
    table: { findFirst: tableFindFirstMock },
    order: { findFirst: orderFindFirstMock },
    paymentAttempt: { findFirst: paymentAttemptFindFirstMock },
  } as unknown as PrismaService;

  let service: GetQrOrderPaymentStatusService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetQrOrderPaymentStatusService(prisma);
    paymentAttemptFindFirstMock.mockResolvedValue(null);
  });

  const order = {
    id: 'order-1',
    status: OrderStatus.ROUTED,
    updatedAt: new Date('2026-07-27T12:00:00.000Z'),
    tableSession: { status: TableSessionStatus.OPEN },
  };

  it('throws the QR error when the token does not resolve to an available table', async () => {
    orderFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue(null);

    await expect(service.execute('missing-token', 'order-1')).rejects.toThrow(
      'El QR indicado no esta disponible.',
    );
  });

  it('throws when the order does not belong to the table of the QR token', async () => {
    orderFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    const failure = service.execute('token-1', 'order-1');

    await expect(failure).rejects.toBeInstanceOf(NotFoundException);
    await expect(failure).rejects.toThrow(
      'La orden indicada no pertenece a la mesa del QR.',
    );
  });

  it('scopes the order lookup to the non virtual, enabled table of the token in one query', async () => {
    orderFindFirstMock.mockResolvedValue(order);

    await service.execute('token-1', 'order-1');

    expect(orderFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: 'order-1',
        tableSession: {
          table: {
            qrToken: 'token-1',
            isVirtual: false,
            status: { not: TableStatus.DISABLED },
          },
        },
      },
      select: {
        id: true,
        status: true,
        updatedAt: true,
        tableSession: { select: { status: true } },
      },
    });
    expect(tableFindFirstMock).not.toHaveBeenCalled();
  });

  it('returns a null payment status when the order has no payment attempts yet', async () => {
    orderFindFirstMock.mockResolvedValue(order);

    const result = await service.execute('token-1', 'order-1');

    expect(result).toEqual({
      orderId: 'order-1',
      orderStatus: OrderStatus.ROUTED,
      attemptStatus: null,
      paymentStatus: null,
      providerReference: null,
      failureReason: null,
      updatedAt: '2026-07-27T12:00:00.000Z',
    });
  });

  it.each([OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED])(
    'reports a %s order of a closed session as CANCELLED with the closed-table message',
    async (orderStatus) => {
      orderFindFirstMock.mockResolvedValue({
        ...order,
        status: orderStatus,
        tableSession: { status: TableSessionStatus.CLOSED },
      });
      paymentAttemptFindFirstMock.mockResolvedValue(null);

      const result = await service.execute('token-1', 'order-1');

      expect(result).toMatchObject({
        orderId: 'order-1',
        orderStatus: OrderStatus.CANCELLED,
        failureReason:
          'La mesa ya fue cerrada. Escanea el QR de nuevo para hacer un pedido nuevo.',
      });
    },
  );

  it('keeps reporting a routed order of a closed session as routed', async () => {
    orderFindFirstMock.mockResolvedValue({
      ...order,
      tableSession: { status: TableSessionStatus.CLOSED },
    });
    paymentAttemptFindFirstMock.mockResolvedValue(null);

    const result = await service.execute('token-1', 'order-1');

    expect(result.orderStatus).toBe(OrderStatus.ROUTED);
  });

  it('reports the latest attempt and its linked payment status', async () => {
    orderFindFirstMock.mockResolvedValue(order);
    paymentAttemptFindFirstMock.mockResolvedValue({
      id: 'attempt-1',
      status: PaymentAttemptStatus.SUCCEEDED,
      providerReference: '999999999',
      failureReason: null,
      updatedAt: new Date('2026-07-27T12:05:00.000Z'),
      payment: { status: PaymentStatus.PAID },
    });

    const result = await service.execute('token-1', 'order-1');

    expect(result).toEqual({
      orderId: 'order-1',
      orderStatus: OrderStatus.ROUTED,
      attemptStatus: PaymentAttemptStatus.SUCCEEDED,
      paymentStatus: PaymentStatus.PAID,
      providerReference: '999999999',
      failureReason: null,
      updatedAt: '2026-07-27T12:05:00.000Z',
    });
    expect(paymentAttemptFindFirstMock).toHaveBeenCalledWith({
      where: { orderId: 'order-1' },
      orderBy: { createdAt: 'desc' },
      include: { payment: true },
    });
  });
});
