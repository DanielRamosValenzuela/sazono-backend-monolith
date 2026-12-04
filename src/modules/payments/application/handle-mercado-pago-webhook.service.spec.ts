import { ConflictException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentAttemptStatus,
  PaymentGatewayProvider,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { FailPaymentService } from './fail-payment.service';
import { FinalizePaymentService } from './finalize-payment.service';
import { HandleMercadoPagoWebhookService } from './handle-mercado-pago-webhook.service';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';
import type { PaymentGatewayPort } from './ports/payment-gateway.port';
import type { ConfirmRedirectPaymentService } from './confirm-redirect-payment.service';
import type { ReconcileMercadoPagoRefundsService } from './reconcile-mercado-pago-refunds.service';
import type { MercadoPagoConfigService } from '../infrastructure/mercado-pago/mercado-pago-config.service';
import type { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';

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

describe('HandleMercadoPagoWebhookService', () => {
  const paymentWebhookEventFindUniqueMock = jest.fn();
  const paymentWebhookEventCreateMock = jest.fn();
  const paymentWebhookEventUpdateMock = jest.fn();
  const paymentWebhookEventUpdateManyMock = jest.fn();
  const paymentAttemptFindFirstMock = jest.fn();
  const paymentAttemptFindUniqueMock = jest.fn();
  const paymentAttemptUpdateMock = jest.fn();
  const billFindUniqueMock = jest.fn();
  const orderFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();

  const prisma = {
    paymentWebhookEvent: {
      findUnique: paymentWebhookEventFindUniqueMock,
      create: paymentWebhookEventCreateMock,
      update: paymentWebhookEventUpdateMock,
      updateMany: paymentWebhookEventUpdateManyMock,
    },
    paymentAttempt: {
      findFirst: paymentAttemptFindFirstMock,
      findUnique: paymentAttemptFindUniqueMock,
      update: paymentAttemptUpdateMock,
    },
    bill: {
      findUnique: billFindUniqueMock,
    },
    order: {
      findUnique: orderFindUniqueMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const getPaymentMock = jest.fn();
  const gateway: PaymentGatewayPort = {
    providerName: 'MERCADO_PAGO',
    checkoutMode: 'embedded',
    charge: jest.fn(),
    getPayment: getPaymentMock,
  };
  const credentials = { accessToken: 'APP_USR-restaurant-token' };

  const resolveAvailableMock = jest.fn();
  const paymentGatewayResolver: PaymentGatewayResolverPort = {
    resolveAvailable: resolveAvailableMock,
    hasConnectedAccount: jest.fn().mockResolvedValue(false),
  };

  const findByExternalAccountIdMock = jest.fn();
  const restaurantPaymentAccountRepository = {
    findByExternalAccountId: findByExternalAccountIdMock,
  } as unknown as RestaurantPaymentAccountRepository;

  const finalizePaymentService = new FinalizePaymentService();
  const failPaymentService = new FailPaymentService();

  const applySnapshotOutcomeMock = jest.fn();
  const confirmRedirectPaymentService = {
    applySnapshotOutcome: applySnapshotOutcomeMock,
  } as unknown as ConfirmRedirectPaymentService;
  const mercadoPagoConfig = {
    apiMode: 'payments',
  } as unknown as { apiMode: 'payments' | 'orders' };

  const reconcileRefundsExecuteMock = jest.fn();
  const reconcileMercadoPagoRefundsService = {
    execute: reconcileRefundsExecuteMock,
  } as unknown as ReconcileMercadoPagoRefundsService;

  let service: HandleMercadoPagoWebhookService;

  beforeEach(() => {
    jest.clearAllMocks();
    mercadoPagoConfig.apiMode = 'payments';
    paymentWebhookEventCreateMock.mockResolvedValue({ id: 'event-1' });
    paymentWebhookEventUpdateMock.mockResolvedValue({});
    resolveAvailableMock.mockResolvedValue([
      {
        provider: PaymentGatewayProvider.MERCADO_PAGO,
        gateway,
        accountId: 'account-1',
        publicKey: null,
        environment: 'sandbox',
        checkoutMode: 'embedded',
        displayPriority: 0,
        credentials,
      },
    ]);
    service = new HandleMercadoPagoWebhookService(
      prisma,
      paymentGatewayResolver,
      restaurantPaymentAccountRepository,
      finalizePaymentService,
      failPaymentService,
      confirmRedirectPaymentService,
      mercadoPagoConfig as unknown as MercadoPagoConfigService,
      reconcileMercadoPagoRefundsService,
    );
  });

  const pendingAttempt = {
    id: 'attempt-1',
    orderId: null,
    billId: 'bill-1',
    restaurantPaymentAccountId: null,
    amount: new Prisma.Decimal(11800),
    provider: 'MERCADO_PAGO',
    providerReference: '999999999',
    providerStatus: null,
    providerStatusDetail: null,
    status: PaymentAttemptStatus.PENDING,
    failureReason: null,
    createdAt: new Date('2026-07-27T12:00:00.000Z'),
    updatedAt: new Date('2026-07-27T12:00:00.000Z'),
  };

  const billWithBranch = {
    branch: {
      restaurantId: 'restaurant-1',
      restaurant: { currency: 'CLP' },
    },
  };

  const uniqueViolation = () =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
    });

  const duplicateBody = {
    id: 555,
    type: 'payment',
    data: { id: '999999999' },
  };

  const deferredRow = (
    processedAt: Date | null,
    processError: string | null,
  ) => ({
    id: 'existing-1',
    processedAt,
    processError,
  });

  it('answers DUPLICATE when the insert hits the unique key of an already processed event, without touching the gateway or the correlation lookups', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(new Date('2026-07-27T12:00:00.000Z'), null),
    );

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DUPLICATE' });
    expect(paymentWebhookEventFindUniqueMock).toHaveBeenCalledWith({
      where: {
        provider_eventId: { provider: 'MERCADO_PAGO', eventId: '555' },
      },
    });
    expect(paymentWebhookEventUpdateManyMock).not.toHaveBeenCalled();
    expect(resolveAvailableMock).not.toHaveBeenCalled();
    expect(paymentAttemptFindFirstMock).not.toHaveBeenCalled();
    expect(getPaymentMock).not.toHaveBeenCalled();
  });

  it('answers DUPLICATE for a concurrent delivery whose first worker is still running (no processedAt yet)', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(null, null),
    );

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DUPLICATE' });
    expect(paymentWebhookEventUpdateManyMock).not.toHaveBeenCalled();
    expect(getPaymentMock).not.toHaveBeenCalled();
  });

  it('answers DUPLICATE for a DEFERRED event that was retried less than a minute ago', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(new Date(Date.now() - 5_000), 'No fue posible correlacionar'),
    );

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DUPLICATE' });
    expect(paymentWebhookEventUpdateManyMock).not.toHaveBeenCalled();
    expect(getPaymentMock).not.toHaveBeenCalled();
  });

  it('reprocesses a DEFERRED event redelivered after a minute and clears process_error once it correlates', async () => {
    const processedAt = new Date(Date.now() - 120_000);
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(processedAt, 'No fue posible correlacionar'),
    );
    paymentWebhookEventUpdateManyMock.mockResolvedValue({ count: 1 });
    paymentAttemptFindFirstMock.mockResolvedValue({
      ...pendingAttempt,
      status: PaymentAttemptStatus.SUCCEEDED,
    });
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    paymentAttemptUpdateMock.mockResolvedValue({});
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'APPROVED',
      rawStatus: 'approved',
    });

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(paymentWebhookEventUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: 'existing-1',
        processedAt,
        processError: { not: null },
      },
      data: { processedAt: expect.any(Date) },
    });
    expect(getPaymentMock).toHaveBeenCalledWith('999999999', credentials);
    expect(paymentWebhookEventUpdateMock).toHaveBeenCalledWith({
      where: { id: 'existing-1' },
      data: { processedAt: expect.any(Date), processError: null },
    });
  });

  it('answers DUPLICATE when another worker claimed the DEFERRED retry first', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(
        new Date(Date.now() - 120_000),
        'No fue posible correlacionar',
      ),
    );
    paymentWebhookEventUpdateManyMock.mockResolvedValue({ count: 0 });

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DUPLICATE' });
    expect(getPaymentMock).not.toHaveBeenCalled();
    expect(paymentWebhookEventUpdateMock).not.toHaveBeenCalled();
  });

  it('keeps an event DEFERRED when the retry still cannot be correlated', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(uniqueViolation());
    paymentWebhookEventFindUniqueMock.mockResolvedValue(
      deferredRow(
        new Date(Date.now() - 120_000),
        'No fue posible correlacionar',
      ),
    );
    paymentWebhookEventUpdateManyMock.mockResolvedValue({ count: 1 });
    paymentAttemptFindFirstMock.mockResolvedValue(null);

    const result = await service.execute({
      body: duplicateBody,
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DEFERRED' });
    expect(paymentWebhookEventUpdateMock).toHaveBeenCalledWith({
      where: { id: 'existing-1' },
      data: {
        processedAt: expect.any(Date),
        processError: expect.stringContaining('No fue posible correlacionar'),
      },
    });
  });

  it('rethrows insert errors that are not a unique violation', async () => {
    paymentWebhookEventCreateMock.mockRejectedValue(new Error('pool timeout'));

    await expect(
      service.execute({ body: duplicateBody, dataId: '999999999' }),
    ).rejects.toThrow('pool timeout');
    expect(paymentWebhookEventFindUniqueMock).not.toHaveBeenCalled();
  });

  it('records and ignores notifications for topics other than payment', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);

    const result = await service.execute({
      body: { id: 556, type: 'merchant_order', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'IGNORED' });
    expect(paymentWebhookEventCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provider: 'MERCADO_PAGO',
          eventId: '556',
          eventType: 'merchant_order',
        }),
      }),
    );
    expect(paymentAttemptFindFirstMock).not.toHaveBeenCalled();
    expect(paymentWebhookEventUpdateMock).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: { processedAt: expect.any(Date), processError: null },
    });
  });

  it('correlates by providerReference, reconsults the gateway and finalizes an approved payment left PENDING', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue(pendingAttempt);
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'APPROVED',
      rawStatus: 'approved',
    });

    const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(11800),
      currency: 'CLP',
      provider: 'MERCADO_PAGO',
      providerReference: '999999999',
      status: 'PAID',
      paidAt: new Date('2026-07-27T12:00:00.000Z'),
    });
    const txBillFindUniqueOrThrowMock = jest.fn().mockResolvedValue({
      id: 'bill-1',
      tableSessionId: 'session-1',
      status: 'OPEN',
      subtotalAmount: new Prisma.Decimal(11800),
      tipAmount: new Prisma.Decimal(0),
      taxAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(11800),
      remainingAmount: new Prisma.Decimal(11800),
    });
    const txBillUpdateMock = jest.fn().mockResolvedValue({});
    const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: { updateMany: txAttemptUpdateManyMock },
          payment: { create: txPaymentCreateMock },
          bill: {
            findUniqueOrThrow: txBillFindUniqueOrThrowMock,
            update: txBillUpdateMock,
          },
          tableSession: { updateMany: txSessionUpdateManyMock },
          $executeRaw: jest.fn().mockResolvedValue(0),
          order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
          orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        }),
    );

    const result = await service.execute({
      body: { id: 557, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(resolveAvailableMock).toHaveBeenCalledWith('restaurant-1');
    expect(getPaymentMock).toHaveBeenCalledWith('999999999', credentials);
    expect(txAttemptUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        providerReference: '999999999',
      }),
    });
    expect(txBillUpdateMock).toHaveBeenCalled();
    expect(paymentWebhookEventUpdateMock).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: { processedAt: expect.any(Date), processError: null },
    });
  });

  it('registers a captured payment on an abandoned bill larger than its balance, keeping it abandoned and auditing it', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue(pendingAttempt);
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'APPROVED',
      rawStatus: 'approved',
    });

    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(11800),
      currency: 'CLP',
      provider: 'MERCADO_PAGO',
      providerReference: '999999999',
      status: 'PAID',
      paidAt: new Date('2026-07-27T12:00:00.000Z'),
    });
    const txBillUpdateMock = jest.fn().mockResolvedValue({
      branchId: 'branch-1',
      branch: { restaurantId: 'restaurant-1' },
    });
    const txAuditCreateMock = jest.fn().mockResolvedValue({});
    const txExecuteRawMock = jest.fn().mockResolvedValue(0);

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          payment: { create: txPaymentCreateMock },
          bill: {
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: 'bill-1',
              tableSessionId: 'session-1',
              status: 'ABANDONED',
              subtotalAmount: new Prisma.Decimal(4000),
              discountAmount: new Prisma.Decimal(0),
              tipAmount: new Prisma.Decimal(0),
              taxAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(4000),
              remainingAmount: new Prisma.Decimal(4000),
            }),
            update: txBillUpdateMock,
          },
          auditLog: { create: txAuditCreateMock },
          tableSession: { updateMany: jest.fn() },
          $executeRaw: txExecuteRawMock,
        }),
    );

    const result = await service.execute({
      body: { id: 558, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(txPaymentCreateMock).toHaveBeenCalledTimes(1);
    const data = (
      txBillUpdateMock.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(data).not.toHaveProperty('status');
    expect(data.remainingAmount).toEqual(new Prisma.Decimal(0));
    expect(txExecuteRawMock).not.toHaveBeenCalled();
    expect(txAuditCreateMock).toHaveBeenCalledTimes(1);
    expect(txAuditCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'PAYMENT_ON_RESOLVED_BILL',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        entityId: 'bill-1',
      }),
    });
  });

  it('treats type order like payment: correlates by the ORD id and reconsults the gateway', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue({
      ...pendingAttempt,
      providerReference: 'ORD01TEST',
    });
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: 'ORD01TEST',
      outcome: 'PENDING',
      rawStatus: 'processing',
    });
    paymentAttemptUpdateMock.mockResolvedValue({});

    const result = await service.execute({
      body: { id: 570, type: 'order', data: { id: 'ORD01TEST' } },
      dataId: 'ORD01TEST',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(paymentAttemptFindFirstMock).toHaveBeenCalledWith({
      where: { provider: 'MERCADO_PAGO', providerReference: 'ORD01TEST' },
    });
    expect(getPaymentMock).toHaveBeenCalledWith('ORD01TEST', credentials);
  });

  it('does not re-finalize an attempt that already left the PENDING state, only records the provider status', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue({
      ...pendingAttempt,
      status: PaymentAttemptStatus.SUCCEEDED,
    });
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'APPROVED',
      rawStatus: 'approved',
    });

    const result = await service.execute({
      body: { id: 558, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(paymentAttemptUpdateMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1' },
      data: { providerStatus: 'approved', providerStatusDetail: null },
    });
  });

  it('does nothing beyond recording the provider status when Mercado Pago still reports in_process/pending', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue(pendingAttempt);
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'PENDING',
      rawStatus: 'in_process',
    });

    const result = await service.execute({
      body: { id: 559, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(paymentAttemptUpdateMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1' },
      data: { providerStatus: 'in_process', providerStatusDetail: null },
    });
  });

  it('fails a rejected attempt and marks its order as PAYMENT_FAILED when the attempt came from a QR order', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue({
      ...pendingAttempt,
      orderId: 'order-1',
    });
    billFindUniqueMock.mockResolvedValue(billWithBranch);
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'REJECTED',
      rawStatus: 'rejected',
      rawStatusDetail: 'cc_rejected_other_reason',
    });

    const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: { updateMany: txAttemptUpdateManyMock },
          order: { updateMany: txOrderUpdateManyMock },
        }),
    );

    const result = await service.execute({
      body: { id: 560, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(txAttemptUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
    expect(txOrderUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: 'order-1',
        status: {
          in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
        },
      },
      data: { status: OrderStatus.PAYMENT_FAILED },
    });
  });

  describe('orders mode', () => {
    const orderAttempt = {
      ...pendingAttempt,
      orderId: 'order-1',
      providerReference: 'ORD01TEST',
    };

    const runOrderWebhook = async (snapshot: Record<string, unknown>) => {
      mercadoPagoConfig.apiMode = 'orders';
      paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
      paymentAttemptFindFirstMock.mockResolvedValue(orderAttempt);
      billFindUniqueMock.mockResolvedValue(billWithBranch);
      paymentAttemptUpdateMock.mockResolvedValue({});
      getPaymentMock.mockResolvedValue({
        providerReference: 'ORD01TEST',
        ...snapshot,
      });

      return service.execute({
        body: { id: 600, type: 'order', data: { id: 'ORD01TEST' } },
        dataId: 'ORD01TEST',
      });
    };

    it('delegates a processed order on a PENDING attempt to the shared finalize path exactly once', async () => {
      applySnapshotOutcomeMock.mockResolvedValue({ kind: 'APPROVED' });

      const result = await runOrderWebhook({
        outcome: 'APPROVED',
        rawStatus: 'processed',
      });

      expect(result).toEqual({ status: 'PROCESSED' });
      expect(applySnapshotOutcomeMock).toHaveBeenCalledTimes(1);
      expect(applySnapshotOutcomeMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'attempt-1', orderId: 'order-1' }),
        expect.objectContaining({ outcome: 'APPROVED' }),
      );
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('delegates failed/canceled/expired orders so the attempt becomes rejected', async () => {
      applySnapshotOutcomeMock.mockResolvedValue({
        kind: 'REJECTED',
        failureReason: 'x',
      });

      const result = await runOrderWebhook({
        outcome: 'REJECTED',
        rawStatus: 'expired',
      });

      expect(result).toEqual({ status: 'PROCESSED' });
      expect(applySnapshotOutcomeMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ outcome: 'REJECTED' }),
      );
    });

    it('treats a concurrent resolution as already applied and never throws or credits twice', async () => {
      applySnapshotOutcomeMock.mockRejectedValue(
        new ConflictException('El intento de pago ya fue resuelto.'),
      );

      const result = await runOrderWebhook({
        outcome: 'APPROVED',
        rawStatus: 'processed',
      });

      expect(result).toEqual({ status: 'PROCESSED' });
      expect(applySnapshotOutcomeMock).toHaveBeenCalledTimes(1);
    });

    it.each(['refunded', 'charged_back'])(
      'only records %s on a PENDING attempt and never finalizes or fails it',
      async (rawStatus) => {
        const result = await runOrderWebhook({
          outcome: 'PENDING',
          rawStatus,
        });

        expect(result).toEqual({ status: 'PROCESSED' });
        expect(applySnapshotOutcomeMock).not.toHaveBeenCalled();
        expect(transactionMock).not.toHaveBeenCalled();
        expect(paymentAttemptUpdateMock).toHaveBeenCalledWith({
          where: { id: 'attempt-1' },
          data: { providerStatus: rawStatus, providerStatusDetail: null },
        });
      },
    );

    it('delegates refunded and charged_back snapshots to the refund reconciliation', async () => {
      mercadoPagoConfig.apiMode = 'orders';
      paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
      paymentAttemptFindFirstMock.mockResolvedValue({
        ...orderAttempt,
        status: PaymentAttemptStatus.SUCCEEDED,
      });
      billFindUniqueMock.mockResolvedValue(billWithBranch);
      paymentAttemptUpdateMock.mockResolvedValue({});
      const snapshot = {
        providerReference: 'ORD01TEST',
        outcome: 'PENDING',
        rawStatus: 'refunded',
        refunds: [{ reference: 'REF1', amount: '1000', outcome: 'APPROVED' }],
      };
      getPaymentMock.mockResolvedValue(snapshot);

      await service.execute({
        body: { id: 602, type: 'order', data: { id: 'ORD01TEST' } },
        dataId: 'ORD01TEST',
      });

      expect(reconcileRefundsExecuteMock).toHaveBeenCalledWith(snapshot);
    });

    it('does not change an already SUCCEEDED attempt when a reversal arrives', async () => {
      mercadoPagoConfig.apiMode = 'orders';
      paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
      paymentAttemptFindFirstMock.mockResolvedValue({
        ...orderAttempt,
        status: PaymentAttemptStatus.SUCCEEDED,
      });
      billFindUniqueMock.mockResolvedValue(billWithBranch);
      paymentAttemptUpdateMock.mockResolvedValue({});
      getPaymentMock.mockResolvedValue({
        providerReference: 'ORD01TEST',
        outcome: 'PENDING',
        rawStatus: 'refunded',
      });

      const result = await service.execute({
        body: { id: 601, type: 'order', data: { id: 'ORD01TEST' } },
        dataId: 'ORD01TEST',
      });

      expect(result).toEqual({ status: 'PROCESSED' });
      expect(applySnapshotOutcomeMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
      expect(paymentAttemptUpdateMock).toHaveBeenCalledWith({
        where: { id: 'attempt-1' },
        data: { providerStatus: 'refunded', providerStatusDetail: null },
      });
    });
  });

  it('defers when no attempt can be correlated by providerReference and the body has no user_id fallback', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue(null);

    const result = await service.execute({
      body: { id: 561, type: 'payment', data: { id: '999999999' } },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'DEFERRED' });
    expect(resolveAvailableMock).not.toHaveBeenCalled();
    expect(paymentWebhookEventUpdateMock).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: { processedAt: expect.any(Date), processError: expect.any(String) },
    });
  });

  it('falls back to external_reference correlation via user_id when providerReference is unknown', async () => {
    paymentWebhookEventFindUniqueMock.mockResolvedValue(null);
    paymentAttemptFindFirstMock.mockResolvedValue(null);
    findByExternalAccountIdMock.mockResolvedValue({
      id: 'account-1',
      restaurantId: 'restaurant-1',
    });
    getPaymentMock.mockResolvedValue({
      providerReference: '999999999',
      outcome: 'PENDING',
      rawStatus: 'pending',
      externalReference: 'attempt-1',
    });
    paymentAttemptFindUniqueMock.mockResolvedValue(pendingAttempt);
    billFindUniqueMock.mockResolvedValue(billWithBranch);

    const result = await service.execute({
      body: {
        id: 562,
        type: 'payment',
        user_id: 44444,
        data: { id: '999999999' },
      },
      dataId: '999999999',
    });

    expect(result).toEqual({ status: 'PROCESSED' });
    expect(findByExternalAccountIdMock).toHaveBeenCalledWith('44444');
    expect(getPaymentMock).toHaveBeenCalledTimes(1);
    expect(paymentAttemptUpdateMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1' },
      data: { providerStatus: 'pending', providerStatusDetail: null },
    });
  });
});
