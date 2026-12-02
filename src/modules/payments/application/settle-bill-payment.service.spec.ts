import { ConflictException, Logger } from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import { reconcileBillSplit } from './reconcile-bill-split';
import { ChargePaymentService } from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
import { SettleBillPaymentService } from './settle-bill-payment.service';
import type { MercadoPagoConfigService } from '../infrastructure/mercado-pago/mercado-pago-config.service';
import type { OfflinePaymentRecorderPort } from './ports/offline-payment-recorder.port';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./reserve-payment-attempt', () => ({
  reservePaymentAttempt: jest.fn(
    (
      client: { paymentAttempt: { create: (args: unknown) => unknown } },
      input: unknown,
    ) => client.paymentAttempt.create({ data: input }),
  ),
}));
jest.mock('./reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('./assert-no-active-terminal-charge', () => ({
  assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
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

describe('SettleBillPaymentService', () => {
  const attemptCreateMock = jest.fn();
  const attemptUpdateManyMock = jest.fn();
  const attemptUpdateMock = jest.fn();
  const attemptFindFirstMock = jest.fn().mockResolvedValue(null);
  const transactionMock = jest.fn();
  const prisma = {
    paymentAttempt: {
      create: attemptCreateMock,
      updateMany: attemptUpdateManyMock,
      update: attemptUpdateMock,
      findFirst: attemptFindFirstMock,
    },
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

  let service: SettleBillPaymentService;

  beforeEach(() => {
    jest.clearAllMocks();
    resolveAvailableMock.mockResolvedValue([]);
    attemptFindFirstMock.mockResolvedValue(null);
    service = new SettleBillPaymentService(
      prisma,
      offlinePaymentRecorder,
      chargePaymentService,
      finalizePaymentService,
      failPaymentService,
    );
  });

  const openBill = {
    id: 'bill-1',
    status: BillStatus.OPEN,
    remainingAmount: new Prisma.Decimal(23600),
    currency: 'CLP',
    restaurantId: 'restaurant-1',
  };

  it('settles a partial payment with tip and leaves the bill partially paid', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-1' });

    const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(11000),
      currency: 'CLP',
      provider: 'MANUAL',
      providerReference: 'manual-ref-1',
      status: PaymentStatus.PAID,
      paidAt: new Date('2026-07-07T12:00:00.000Z'),
    });
    const txBillFindUniqueOrThrowMock = jest.fn().mockResolvedValue({
      id: 'bill-1',
      tableSessionId: 'session-1',
      status: BillStatus.OPEN,
      subtotalAmount: new Prisma.Decimal(23600),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      taxAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(23600),
      remainingAmount: new Prisma.Decimal(23600),
    });
    const txBillUpdateMock = jest.fn().mockResolvedValue({});
    const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 0 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: { updateMany: txAttemptUpdateManyMock },
          payment: { create: txPaymentCreateMock },
          bill: {
            findUniqueOrThrow: txBillFindUniqueOrThrowMock,
            update: txBillUpdateMock,
          },
          restaurantTaxProviderAccount: {
            findFirst: jest.fn().mockResolvedValue(null),
          },
          tableSession: { updateMany: txSessionUpdateManyMock },
          order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
          orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        }),
    );
    const result = await service.execute(
      PaymentChannel.STAFF_OFFLINE,
      openBill,
      new Prisma.Decimal(10000),
      new Prisma.Decimal(1000),
    );

    expect(result.status).toBe(PaymentStatus.PAID);
    expect(result.bill.status).toBe(BillStatus.PARTIALLY_PAID);
    expect(result.bill.totalAmount).toBe('24600');
    expect(result.bill.remainingAmount).toBe('13600');
    expect(txSessionUpdateManyMock).not.toHaveBeenCalled();
    expect(resolveAvailableMock).not.toHaveBeenCalled();
    expect(reconcileBillSplit).toHaveBeenCalledWith(
      expect.anything(),
      'bill-1',
    );
  });

  it('persists tip separately plus the collector method, cashier and source on the payment', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-1' });

    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(11000),
      currency: 'CLP',
      provider: 'MANUAL',
      providerReference: 'manual-ref-1',
      status: PaymentStatus.PAID,
      paidAt: new Date('2026-07-07T12:00:00.000Z'),
    });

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
              status: BillStatus.OPEN,
              subtotalAmount: new Prisma.Decimal(23600),
              discountAmount: new Prisma.Decimal(0),
              tipAmount: new Prisma.Decimal(0),
              taxAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(23600),
              remainingAmount: new Prisma.Decimal(23600),
            }),
            update: jest.fn().mockResolvedValue({}),
            findUnique: jest.fn().mockResolvedValue(null),
          },
          tableSession: { updateMany: jest.fn() },
          order: { updateMany: jest.fn() },
          orderItem: { updateMany: jest.fn() },
        }),
    );

    await service.execute(
      PaymentChannel.STAFF_OFFLINE,
      openBill,
      new Prisma.Decimal(10000),
      new Prisma.Decimal(1000),
      undefined,
      {
        staffUserId: 'staff-9',
        source: PaymentSource.CASHIER,
        method: PaymentMethod.VOUCHER,
      },
    );

    const data = (
      txPaymentCreateMock.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;

    expect(String(data.amount)).toBe('11000');
    expect(String(data.tipAmount)).toBe('1000');
    expect(data).toMatchObject({
      method: PaymentMethod.VOUCHER,
      staffUserId: 'staff-9',
      source: 'CASHIER',
    });
  });

  it('marks the session PAYMENT_COMPLETED when the payment settles the full balance', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-2' });

    const txPaymentCreateMock = jest.fn().mockResolvedValue({
      id: 'payment-1',
      billId: 'bill-1',
      amount: new Prisma.Decimal(23600),
      currency: 'CLP',
      provider: 'MANUAL',
      providerReference: 'manual-ref-2',
      status: PaymentStatus.PAID,
      paidAt: new Date('2026-07-07T12:00:00.000Z'),
    });
    const txBillFindUniqueOrThrowMock = jest.fn().mockResolvedValue({
      id: 'bill-1',
      tableSessionId: 'session-1',
      status: BillStatus.OPEN,
      subtotalAmount: new Prisma.Decimal(23600),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      taxAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(23600),
      remainingAmount: new Prisma.Decimal(23600),
    });
    const txBillUpdateMock = jest.fn().mockResolvedValue({});
    const txSessionUpdateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 1 });

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          paymentAttempt: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          payment: { create: txPaymentCreateMock },
          bill: {
            findUniqueOrThrow: txBillFindUniqueOrThrowMock,
            update: txBillUpdateMock,
          },
          restaurantTaxProviderAccount: {
            findFirst: jest.fn().mockResolvedValue(null),
          },
          tableSession: { updateMany: txSessionUpdateManyMock },
          order: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
          orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        }),
    );

    const result = await service.execute(
      PaymentChannel.QR_ONLINE,
      openBill,
      new Prisma.Decimal(23600),
      new Prisma.Decimal(0),
    );

    expect(result.bill.status).toBe(BillStatus.PAID);
    expect(result.bill.remainingAmount).toBe('0');
    expect(resolveAvailableMock).toHaveBeenCalledWith('restaurant-1');

    const sessionUpdateArgs = txSessionUpdateManyMock.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(sessionUpdateArgs.where).toMatchObject({ id: 'session-1' });
    expect(sessionUpdateArgs.data).toEqual({
      status: TableSessionStatus.PAYMENT_COMPLETED,
    });
  });

  it('rejects payments above the remaining balance', async () => {
    await expect(
      service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        new Prisma.Decimal(30000),
        new Prisma.Decimal(0),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'PAYMENT_EXCEEDS_REMAINING',
        remainingAmount: '23600',
      },
    });

    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it('rejects payments over a bill that is not payable', async () => {
    await expect(
      service.execute(
        PaymentChannel.STAFF_OFFLINE,
        { ...openBill, status: BillStatus.PAID },
        new Prisma.Decimal(1000),
        new Prisma.Decimal(0),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('records the failed attempt and rejects when the charge is not approved', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateManyMock.mockResolvedValue({ count: 1 });

    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'SETTLED',
      approved: false,
      providerName: 'MANUAL',
      failureReason: 'Fondos insuficientes.',
    });
    const rejectingChargePaymentService = {
      execute: chargeExecuteMock,
    } as unknown as ChargePaymentService;

    const rejectingService = new SettleBillPaymentService(
      prisma,
      offlinePaymentRecorder,
      rejectingChargePaymentService,
      finalizePaymentService,
      failPaymentService,
    );

    await expect(
      rejectingService.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        new Prisma.Decimal(10000),
        new Prisma.Decimal(0),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(attemptUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
        data: expect.objectContaining({
          status: PaymentAttemptStatus.FAILED,
          failureReason: 'Fondos insuficientes.',
        }),
      }),
    );
  });

  it('persists the attempt as PENDING and neither credits the bill nor fails the attempt when the gateway reports a pending charge', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateMock.mockResolvedValue({});

    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'PENDING',
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    });
    const pendingService = new SettleBillPaymentService(
      prisma,
      offlinePaymentRecorder,
      { execute: chargeExecuteMock } as unknown as ChargePaymentService,
      finalizePaymentService,
      failPaymentService,
    );

    await expect(
      pendingService.execute(
        PaymentChannel.QR_ONLINE,
        openBill,
        new Prisma.Decimal(10000),
        new Prisma.Decimal(500),
        { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
      ),
    ).rejects.toThrow(/en revision/);

    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ tipAmount: new Prisma.Decimal(500) }),
    });
    expect(attemptUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('refuses a new charge while a Mercado Pago attempt for the same bill is still in review', async () => {
    attemptFindFirstMock.mockResolvedValue({ id: 'attempt-0' });

    await expect(
      service.execute(
        PaymentChannel.QR_ONLINE,
        openBill,
        new Prisma.Decimal(10000),
        new Prisma.Decimal(0),
      ),
    ).rejects.toThrow(/en revision/);

    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it('forwards the checkout payload to the charge service for QR_ONLINE without ever building one for STAFF_OFFLINE', async () => {
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateManyMock.mockResolvedValue({ count: 1 });

    const chargeExecuteMock = jest.fn().mockResolvedValue({
      kind: 'SETTLED',
      approved: false,
      providerName: 'MERCADO_PAGO',
      failureReason: 'La tarjeta no tiene saldo suficiente.',
    });
    const spyingChargePaymentService = {
      execute: chargeExecuteMock,
    } as unknown as ChargePaymentService;

    const spyingService = new SettleBillPaymentService(
      prisma,
      offlinePaymentRecorder,
      spyingChargePaymentService,
      finalizePaymentService,
      failPaymentService,
    );

    const checkout = {
      cardToken: 'card-token-1',
      paymentMethodId: 'visa',
      installments: 1,
    };

    await expect(
      spyingService.execute(
        PaymentChannel.QR_ONLINE,
        openBill,
        new Prisma.Decimal(10000),
        new Prisma.Decimal(0),
        checkout,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(chargeExecuteMock).toHaveBeenCalledWith(
      expect.objectContaining({ channel: PaymentChannel.QR_ONLINE, checkout }),
    );
  });

  describe('when the booking transaction fails after the charge', () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error');

    beforeEach(() => {
      errorSpy.mockImplementation();
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      attemptUpdateManyMock.mockResolvedValue({ count: 1 });
    });

    afterAll(() => {
      errorSpy.mockRestore();
    });

    const buildService = (chargeResult: unknown) =>
      new SettleBillPaymentService(
        prisma,
        offlinePaymentRecorder,
        {
          execute: jest.fn().mockResolvedValue(chargeResult),
        } as unknown as ChargePaymentService,
        finalizePaymentService,
        failPaymentService,
      );

    it('fails the offline attempt and rethrows the original error', async () => {
      const failure = new ConflictException({
        message: 'El monto pagado supera el saldo pendiente de la cuenta.',
        code: 'PAYMENT_EXCEEDS_REMAINING',
      });
      transactionMock.mockRejectedValue(failure);

      await expect(
        buildService({
          kind: 'SETTLED',
          approved: true,
          providerName: 'MANUAL',
          providerReference: 'manual-ref-1',
        }).execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          new Prisma.Decimal(10000),
          new Prisma.Decimal(0),
        ),
      ).rejects.toBe(failure);

      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: {
          id: 'attempt-1',
          status: PaymentAttemptStatus.PENDING,
          provider: 'MANUAL',
        },
        data: {
          status: PaymentAttemptStatus.FAILED,
          failureReason:
            'El monto pagado supera el saldo pendiente de la cuenta.',
        },
      });
    });

    it('leaves the attempt PENDING and logs it when a gateway already approved the charge', async () => {
      const failure = new Error('connection reset');
      transactionMock.mockRejectedValue(failure);

      await expect(
        buildService({
          kind: 'SETTLED',
          approved: true,
          providerName: 'MERCADO_PAGO',
          providerReference: 'ORD01',
        }).execute(
          PaymentChannel.QR_ONLINE,
          openBill,
          new Prisma.Decimal(10000),
          new Prisma.Decimal(0),
          { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
        ),
      ).rejects.toBe(failure);

      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('attempt-1'),
        expect.anything(),
      );
    });

    it('does not book anything while a terminal charge is active on the bill', async () => {
      const blocked = new ConflictException({
        message: 'La cuenta tiene un cobro con terminal en curso.',
        code: 'BILL_HAS_ACTIVE_CHARGE',
      });
      jest.mocked(assertNoActiveTerminalCharge).mockRejectedValueOnce(blocked);
      const paymentCreateMock = jest.fn();
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({ payment: { create: paymentCreateMock } }),
      );

      await expect(
        buildService({
          kind: 'SETTLED',
          approved: true,
          providerName: 'MANUAL',
          providerReference: 'manual-ref-1',
        }).execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          new Prisma.Decimal(10000),
          new Prisma.Decimal(0),
        ),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });

      expect(paymentCreateMock).not.toHaveBeenCalled();
      expect(attemptUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: PaymentAttemptStatus.FAILED,
          }),
        }),
      );
    });

    it('maps a transaction timeout to a retryable 409', async () => {
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('timeout', {
          code: 'P2028',
          clientVersion: 'test',
        }),
      );

      await expect(
        buildService({
          kind: 'SETTLED',
          approved: true,
          providerName: 'MANUAL',
          providerReference: 'manual-ref-1',
        }).execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          new Prisma.Decimal(10000),
          new Prisma.Decimal(0),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_BUSY' },
      });
    });
  });
});
