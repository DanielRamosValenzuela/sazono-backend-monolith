import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderItemStatus, OrderStatus, Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CancelQrOrderService } from './cancel-qr-order.service';
import { cancelUnpaidQrOrder } from './cancel-unpaid-qr-order';

jest.mock('./cancel-unpaid-qr-order', () => ({
  ...jest.requireActual<object>('./cancel-unpaid-qr-order'),
  cancelUnpaidQrOrder: jest.fn(),
}));

describe('CancelQrOrderService', () => {
  const orderFindFirstMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const cancelMock = jest.mocked(cancelUnpaidQrOrder);
  const prisma = {
    order: {
      findFirst: orderFindFirstMock,
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  let service: CancelQrOrderService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new CancelQrOrderService(prisma, auditService);
    orderFindFirstMock.mockResolvedValue({
      id: 'order-1',
      billId: 'bill-1',
      tableSessionId: 'session-1',
      branchId: 'branch-1',
      branch: { restaurantId: 'restaurant-1' },
    });
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback({}),
    );
    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [
        {
          id: 'item-1',
          nameSnapshot: 'Pisco Sour',
          priceSnapshot: new Prisma.Decimal(5900),
          quantity: 1,
          status: OrderItemStatus.CANCELLED,
          modifiers: [],
        },
      ],
    });
  });

  it('looks the order up through the QR token table only', async () => {
    cancelMock.mockResolvedValue('CANCELLED');

    await service.execute('qr-token', 'order-1');

    expect(orderFindFirstMock.mock.calls[0][0]).toMatchObject({
      where: {
        id: 'order-1',
        tableSession: { table: { qrToken: 'qr-token', isVirtual: false } },
      },
    });
  });

  it('audits the cancellation as a diner action without a staff actor', async () => {
    cancelMock.mockResolvedValue('CANCELLED');

    await service.execute('qr-token', 'order-1');

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: null,
      actorRole: null,
      action: 'ORDER_CANCELLED',
      entityType: 'Order',
      entityId: 'order-1',
      before: { billId: 'bill-1' },
      after: { status: OrderStatus.CANCELLED, by: 'DINER' },
    });
  });

  it('returns the cancelled order without staff-only fields', async () => {
    cancelMock.mockResolvedValue('CANCELLED');

    const result = await service.execute('qr-token', 'order-1');

    expect(result.status).toBe(OrderStatus.CANCELLED);
    expect(result).not.toHaveProperty('billId');
  });

  it('answers 404 for orders of other tables or unknown tokens', async () => {
    orderFindFirstMock.mockResolvedValue(null);

    await expect(service.execute('qr-token', 'order-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(cancelMock).not.toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('answers 409 ORDER_NOT_CANCELLABLE once the order is paid or already cancelled', async () => {
    cancelMock.mockResolvedValue('NOT_UNPAID');

    const failure = service.execute('qr-token', 'order-1');

    await expect(failure).rejects.toBeInstanceOf(ConflictException);
    await expect(failure).rejects.toMatchObject({
      response: { code: 'ORDER_NOT_CANCELLABLE' },
    });
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('answers 409 PAYMENT_IN_PROGRESS while a payment is pending', async () => {
    cancelMock.mockResolvedValue('PAYMENT_IN_PROGRESS');

    await expect(service.execute('qr-token', 'order-1')).rejects.toMatchObject({
      response: { code: 'PAYMENT_IN_PROGRESS' },
    });
    expect(auditRecordMock).not.toHaveBeenCalled();
  });
});
