import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  BillStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { enqueueStationTicketPrintsAfterCommit } from '../../printing/application/enqueue-station-ticket-print';
import { ChargePaymentService } from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import { FinalizePaymentService } from './finalize-payment.service';
import { PayQrOrderService } from './pay-qr-order.service';
import { reservePaymentAttempt } from './reserve-payment-attempt';
import type { MercadoPagoConfigService } from '../infrastructure/mercado-pago/mercado-pago-config.service';
import type { OfflinePaymentRecorderPort } from './ports/offline-payment-recorder.port';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';
import type { ApprovedChargeCompensationService } from './approved-charge-compensation.service';

jest.mock('./reserve-payment-attempt', () => ({
  reservePaymentAttempt: jest.fn(
    (
      client: { paymentAttempt: { create: (args: unknown) => unknown } },
      input: unknown,
    ) => client.paymentAttempt.create({ data: input }),
  ),
}));
jest.mock('./assert-no-active-terminal-charge', () => ({
  assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../printing/application/enqueue-station-ticket-print', () => ({
  enqueueStationTicketPrintsAfterCommit: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (
      tx: { bill: { findUniqueOrThrow: (args: unknown) => unknown } },
      id: string,
    ) => tx.bill.findUniqueOrThrow({ where: { id } }),
  ),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        new (jest.requireActual<{ Prisma: typeof Prisma }>(
          '@prisma/client',
        ).Prisma.Decimal)(0),
      ),
    ),
}));

jest.mock('../../billing/application/enqueue-boleta');

describe('PayQrOrderService', () => {
  const compensateMock = jest.fn().mockResolvedValue(undefined);
  const approvedChargeCompensation = {
    execute: compensateMock,
  } as unknown as ApprovedChargeCompensationService;
  const tableFindUniqueMock = jest.fn();
  const orderFindUniqueMock = jest.fn();
  const attemptCreateMock = jest.fn();
  const attemptUpdateMock = jest.fn();
  const attemptFindFirstMock = jest.fn().mockResolvedValue(null);
  const transactionMock = jest.fn();
  const billDiscountFindManyMock = jest.fn();
  const billFindUniqueOrThrowMock = jest.fn();
  const billItemFindManyMock = jest.fn();
  const prisma = {
    table: {
      findUnique: tableFindUniqueMock,
    },
    order: {
      findUnique: orderFindUniqueMock,
    },
    paymentAttempt: {
      create: attemptCreateMock,
      updateMany: attemptUpdateMock,
      findFirst: attemptFindFirstMock,
    },
    billDiscount: { findMany: billDiscountFindManyMock },
    bill: { findUniqueOrThrow: billFindUniqueOrThrowMock },
    billItem: { findMany: billItemFindManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const recordMock = jest.fn();
  const offlinePaymentRecorder: OfflinePaymentRecorderPort = {
    providerName: 'MANUAL',
    record: recordMock,
  };
  const resolveAvailableMock = jest.fn().mockResolvedValue([]);
  const paymentGatewayResolver: PaymentGatewayResolverPort = {
    resolveAvailable: resolveAvailableMock,
    hasConnectedAccount: jest.fn().mockResolvedValue(false),
  };
  const mercadoPagoConfig = {
    qrGatewayRequired: false,
  } as unknown as MercadoPagoConfigService;
  const chargePaymentService = new ChargePaymentService(
    offlinePaymentRecorder,
    paymentGatewayResolver,
    mercadoPagoConfig,
  );
  const finalizePaymentService = new FinalizePaymentService();
  const failPaymentService = new FailPaymentService();

  let service: PayQrOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    resolveAvailableMock.mockResolvedValue([]);
    attemptFindFirstMock.mockResolvedValue(null);
    billDiscountFindManyMock.mockResolvedValue([]);
    service = new PayQrOrderService(
      prisma,
      offlinePaymentRecorder,
      chargePaymentService,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      approvedChargeCompensation,
    );
  });

  const table = {
    id: 'table-1',
    status: TableStatus.OCCUPIED,
  };

  const awaitingOrder = {
    id: 'order-1',
    billId: 'bill-1',
    branchId: 'branch-1',
    status: OrderStatus.AWAITING_PAYMENT,
    tableSession: {
      tableId: 'table-1',
      status: TableSessionStatus.OPEN,
    },
    branch: {
      restaurantId: 'restaurant-1',
      restaurant: {
        currency: 'CLP',
      },
    },
    orderItems: [
      {
        id: 'order-item-1',
        nameSnapshot: 'Pisco Sour',
        priceSnapshot: new Prisma.Decimal(5900),
        quantity: 2,
        preparationStationId: 'station-bar',
      },
    ],
  };

  it('leaves the attempt PENDING and the order untouched when the gateway reports a pending charge', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateMock.mockResolvedValue({});

    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'PENDING',
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    });
    const pendingService = new PayQrOrderService(
      prisma,
      offlinePaymentRecorder,
      { execute: chargeExecuteMock } as unknown as ChargePaymentService,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      approvedChargeCompensation,
    );

    await expect(
      pendingService.execute('qr-token', 'order-1', {
        tipAmount: '1000',
        cardToken: 't',
        paymentMethodId: 'visa',
        installments: 1,
      }),
    ).rejects.toThrow(/en revision/);

    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ tipAmount: new Prisma.Decimal(1000) }),
    });
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('charges only the discounted delta when the bill has an active percent discount', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    billDiscountFindManyMock.mockResolvedValue([
      {
        id: 'discount-1',
        billItemId: null,
        type: 'PERCENT',
        value: new Prisma.Decimal(10),
      },
    ]);
    billFindUniqueOrThrowMock.mockResolvedValue({
      subtotalAmount: new Prisma.Decimal(10000),
      tipAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(9000),
    });
    billItemFindManyMock.mockResolvedValue([
      { id: 'bill-item-1', totalPrice: new Prisma.Decimal(10000) },
    ]);

    const pendingService = new PayQrOrderService(
      prisma,
      offlinePaymentRecorder,
      {
        execute: jest.fn().mockResolvedValue({
          kind: 'PENDING',
          providerName: 'MERCADO_PAGO',
          providerReference: 'ORD01',
        }),
      } as unknown as ChargePaymentService,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      approvedChargeCompensation,
    );

    await expect(
      pendingService.execute('qr-token', 'order-1', { tipAmount: '500' }),
    ).rejects.toThrow(/en revision/);

    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: new Prisma.Decimal(11120) }),
    });
  });

  it('refuses a new charge while a Mercado Pago attempt for the order is still in review', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptFindFirstMock.mockResolvedValue({ id: 'attempt-0' });

    await expect(service.execute('qr-token', 'order-1', {})).rejects.toThrow(
      /en revision/,
    );

    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it('approves the payment, charges the bill, routes the order and settles the payment', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-1' });

    const txOrderFindUniqueOrThrowMock = jest.fn().mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.ROUTED,
    });
    const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(11800),
      currency: 'CLP',
      provider: 'MANUAL',
      providerReference: 'manual-ref-1',
      status: PaymentStatus.PAID,
      paidAt: new Date('2026-07-07T12:00:00.000Z'),
    });
    const txBillFindUniqueOrThrowMock = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'bill-1',
        tableSessionId: 'session-1',
        status: BillStatus.OPEN,
        subtotalAmount: new Prisma.Decimal(0),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(0),
        remainingAmount: new Prisma.Decimal(0),
      })
      .mockResolvedValueOnce({
        id: 'bill-1',
        tableSessionId: 'session-1',
        status: BillStatus.OPEN,
        subtotalAmount: new Prisma.Decimal(11800),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(11800),
        remainingAmount: new Prisma.Decimal(11800),
      });
    const txBillItemCreateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txBillUpdateMock = jest.fn().mockResolvedValue({});
    const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txStationTicketCreateMock = jest.fn().mockResolvedValue({});
    const txOrderUpdateMock = jest.fn().mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.ROUTED,
    });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: {
            findUniqueOrThrow: txOrderFindUniqueOrThrowMock,
            update: txOrderUpdateMock,
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          paymentAttempt: { updateMany: txAttemptUpdateManyMock },
          payment: { create: txPaymentCreateMock },
          bill: {
            findUniqueOrThrow: txBillFindUniqueOrThrowMock,
            update: txBillUpdateMock,
          },
          billItem: { createMany: txBillItemCreateManyMock },
          tableSession: { updateMany: txSessionUpdateManyMock },
          $executeRaw: jest.fn().mockResolvedValue(0),
          orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
          stationTicket: { createMany: txStationTicketCreateMock },
          stationTicketItem: {
            createMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
        }),
    );

    const result = await service.execute('qr-token-1', 'order-1', {
      tipAmount: '0',
    });

    expect(result.status).toBe(PaymentStatus.PAID);
    expect(result.order?.status).toBe(OrderStatus.ROUTED);
    expect(result.bill.remainingAmount).toBe('0');
    expect(result.bill.status).toBe(BillStatus.PAID);
    expect(txBillItemCreateManyMock).toHaveBeenCalled();
    expect(txStationTicketCreateMock).toHaveBeenCalledTimes(1);
    expect(txSessionUpdateManyMock).toHaveBeenCalled();
    expect(resolveAvailableMock).toHaveBeenCalledWith('restaurant-1');
  });

  it('marks the order as PAYMENT_FAILED when the provider rejects the charge', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });

    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'SETTLED',
      approved: false,
      providerName: 'MANUAL',
      failureReason: 'Fondos insuficientes.',
    });
    const rejectingChargePaymentService = {
      execute: chargeExecuteMock,
    } as unknown as ChargePaymentService;
    const rejectingService = new PayQrOrderService(
      prisma,
      offlinePaymentRecorder,
      rejectingChargePaymentService,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      approvedChargeCompensation,
    );

    const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txOrderUpdateMock = jest.fn().mockResolvedValue({});

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: { updateMany: txAttemptUpdateManyMock },
          order: { update: txOrderUpdateMock },
        }),
    );

    await expect(
      rejectingService.execute('qr-token-1', 'order-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(txAttemptUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
        data: expect.objectContaining({
          status: PaymentAttemptStatus.FAILED,
          failureReason: 'Fondos insuficientes.',
        }),
      }),
    );
    expect(txOrderUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: OrderStatus.PAYMENT_FAILED },
      }),
    );
  });

  it('rejects paying an order that does not belong to the QR table', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue({
      ...awaitingOrder,
      tableSession: {
        tableId: 'another-table',
      },
    });

    await expect(
      service.execute('qr-token-1', 'order-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([TableSessionStatus.CLOSED, TableSessionStatus.ABANDONED])(
    'rejects with TABLE_SESSION_CLOSED when the session is %s without reserving or charging',
    async (sessionStatus) => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue({
        ...awaitingOrder,
        tableSession: { tableId: 'table-1', status: sessionStatus },
      });
      const chargeSpy = jest.spyOn(chargePaymentService, 'execute');

      await expect(
        service.execute('qr-token-1', 'order-1', {}),
      ).rejects.toMatchObject({ response: { code: 'TABLE_SESSION_CLOSED' } });

      expect(reservePaymentAttempt).not.toHaveBeenCalled();
      expect(chargeSpy).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    },
  );

  it('still pays an order whose session is PAYMENT_COMPLETED', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue({
      ...awaitingOrder,
      tableSession: {
        tableId: 'table-1',
        status: TableSessionStatus.PAYMENT_COMPLETED,
      },
    });
    jest.mocked(reservePaymentAttempt).mockRejectedValueOnce(
      new ConflictException({
        message: 'Ya hay un pago en curso para esta cuenta.',
        code: 'PAYMENT_IN_PROGRESS',
      }),
    );

    await expect(
      service.execute('qr-token-1', 'order-1', {}),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_PROGRESS' } });
    expect(reservePaymentAttempt).toHaveBeenCalledTimes(1);
  });

  it('does not charge when another payment is already in flight for the order', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    jest.mocked(reservePaymentAttempt).mockRejectedValueOnce(
      new ConflictException({
        message: 'Ya hay un pago en curso para esta cuenta.',
        code: 'PAYMENT_IN_PROGRESS',
      }),
    );
    const chargeSpy = jest.spyOn(chargePaymentService, 'execute');

    await expect(
      service.execute('qr-token-1', 'order-1', {}),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_PROGRESS' } });

    expect(chargeSpy).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('fails the offline attempt when the order claim loses the race', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateMock.mockResolvedValue({ count: 1 });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-1' });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        }),
    );

    await expect(
      service.execute('qr-token-1', 'order-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: {
        id: 'attempt-1',
        status: PaymentAttemptStatus.PENDING,
        provider: 'MANUAL',
      },
      data: {
        status: PaymentAttemptStatus.FAILED,
        failureReason: 'La orden ya fue pagada o cancelada.',
      },
    });
  });

  it('hands the approved gateway charge to the compensation service when the order claim loses the race', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'SETTLED',
      approved: true,
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        }),
    );
    const gatewayService = new PayQrOrderService(
      prisma,
      offlinePaymentRecorder,
      { execute: chargeExecuteMock } as unknown as ChargePaymentService,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      approvedChargeCompensation,
    );

    await expect(
      gatewayService.execute('qr-token-1', 'order-1', {
        cardToken: 't',
        paymentMethodId: 'visa',
        installments: 1,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(compensateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: 'attempt-1',
        billId: 'bill-1',
        restaurantId: 'restaurant-1',
        currency: 'CLP',
        amount: new Prisma.Decimal(11800),
        charge: expect.objectContaining({ providerName: 'MERCADO_PAGO' }),
      }),
    );
    expect(attemptUpdateMock).not.toHaveBeenCalled();
  });

  it('rejects a tip above the order amount before reserving any attempt', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue(awaitingOrder);

    await expect(
      service.execute('qr-token', 'order-1', { tipAmount: '11801' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TIP_TOO_HIGH' },
    });

    expect(attemptCreateMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('rejects paying an order that is not awaiting payment', async () => {
    tableFindUniqueMock.mockResolvedValue(table);
    orderFindUniqueMock.mockResolvedValue({
      ...awaitingOrder,
      status: OrderStatus.ROUTED,
    });

    await expect(
      service.execute('qr-token-1', 'order-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe('with an Idempotency-Key', () => {
    const KEY = 'diner-key-0001';
    const emitMock = jest.fn();
    const chargeExecuteMock = jest.fn();
    const keyedService = () =>
      new PayQrOrderService(
        prisma,
        offlinePaymentRecorder,
        { execute: chargeExecuteMock } as unknown as ChargePaymentService,
        finalizePaymentService,
        failPaymentService,
        { emit: emitMock } as unknown as EventEmitter2,
        approvedChargeCompensation,
      );
    const succeededAttempt = (overrides: Record<string, unknown> = {}) => ({
      id: 'attempt-9',
      billId: 'bill-1',
      orderId: 'order-1',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(12800),
      tipAmount: new Prisma.Decimal(1000),
      status: PaymentAttemptStatus.SUCCEEDED,
      providerReference: 'ORD9',
      payment: {
        id: 'payment-9',
        billId: 'bill-1',
        amount: new Prisma.Decimal(12800),
        currency: 'CLP',
        provider: 'MERCADO_PAGO',
        providerReference: 'ORD9',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-12-05T12:00:00.000Z'),
      },
      ...overrides,
    });
    const paidBill = {
      id: 'bill-1',
      status: BillStatus.PAID,
      subtotalAmount: new Prisma.Decimal(11800),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(1000),
      totalAmount: new Prisma.Decimal(12800),
      remainingAmount: new Prisma.Decimal(0),
    };

    it('returns the original payment on a SUCCEEDED replay even though the order is already ROUTED and never charges again', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue({
        ...awaitingOrder,
        status: OrderStatus.ROUTED,
      });
      attemptFindFirstMock.mockResolvedValueOnce(succeededAttempt());
      billFindUniqueOrThrowMock.mockResolvedValue(paidBill);

      const result = await keyedService().execute(
        'qr-token',
        'order-1',
        { tipAmount: '1000', cardToken: 'other-card', paymentMethodId: 'visa' },
        KEY,
      );

      expect(result).toMatchObject({
        paymentId: 'payment-9',
        providerReference: 'ORD9',
        order: { orderId: 'order-1', status: OrderStatus.ROUTED },
        bill: { status: BillStatus.PAID, remainingAmount: '0' },
      });
      expect(chargeExecuteMock).not.toHaveBeenCalled();
      expect(reservePaymentAttempt).not.toHaveBeenCalled();
      expect(enqueueStationTicketPrintsAfterCommit).not.toHaveBeenCalled();
      expect(emitMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('scopes the key lookup to the table of the QR', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      chargeExecuteMock.mockResolvedValue({
        kind: 'PENDING',
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      });
      attemptUpdateMock.mockResolvedValue({});

      await expect(
        keyedService().execute(
          'qr-token',
          'order-1',
          { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
          KEY,
        ),
      ).rejects.toThrow(/en revision/);

      expect(attemptFindFirstMock.mock.calls[0][0]).toMatchObject({
        where: {
          idempotencyKey: KEY,
          bill: { tableSession: { tableId: 'table-1' } },
        },
      });
      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({ idempotencyKey: KEY }),
      });
    });

    it('does not query by key nor persist one without the header', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      chargeExecuteMock.mockResolvedValue({
        kind: 'PENDING',
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      });
      attemptUpdateMock.mockResolvedValue({});

      await expect(
        keyedService().execute('qr-token', 'order-1', {
          cardToken: 't',
          paymentMethodId: 'visa',
          installments: 1,
        }),
      ).rejects.toThrow(/en revision/);

      for (const call of attemptFindFirstMock.mock.calls as Array<
        [{ where: Record<string, unknown> }]
      >) {
        expect(call[0].where).not.toHaveProperty('idempotencyKey');
      }
      expect(
        (
          attemptCreateMock.mock.calls[0] as [{ data: Record<string, unknown> }]
        )[0].data.idempotencyKey,
      ).toBeUndefined();
    });

    it('rejects a key that belongs to another order of the same table without reserving anything', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptFindFirstMock.mockResolvedValueOnce(
        succeededAttempt({ orderId: 'order-2' }),
      );

      await expect(
        keyedService().execute(
          'qr-token',
          'order-1',
          { tipAmount: '1000' },
          KEY,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' },
      });

      expect(reservePaymentAttempt).not.toHaveBeenCalled();
      expect(chargeExecuteMock).not.toHaveBeenCalled();
    });

    it('answers PAYMENT_IN_PROGRESS while the first attempt with the key is still pending', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptFindFirstMock.mockResolvedValueOnce(
        succeededAttempt({
          status: PaymentAttemptStatus.PENDING,
          providerReference: null,
          payment: null,
        }),
      );

      await expect(
        keyedService().execute(
          'qr-token',
          'order-1',
          { tipAmount: '1000' },
          KEY,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });

      expect(reservePaymentAttempt).not.toHaveBeenCalled();
    });

    it('launches the order read and the key lookup without waiting for each other', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      let releaseOrder: (value: unknown) => void = () => undefined;
      orderFindUniqueMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseOrder = resolve;
          }),
      );
      attemptFindFirstMock.mockImplementationOnce(() => {
        releaseOrder({ ...awaitingOrder, status: OrderStatus.ROUTED });

        return Promise.resolve(succeededAttempt());
      });
      billFindUniqueOrThrowMock.mockResolvedValue(paidBill);

      const result = await keyedService().execute(
        'qr-token',
        'order-1',
        { tipAmount: '1000' },
        KEY,
      );

      expect(result.paymentId).toBe('payment-9');
    });
  });
});
