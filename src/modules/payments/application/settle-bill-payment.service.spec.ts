import { ConflictException, Logger } from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TerminalChargeStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import { reconcileBillSplit } from './reconcile-bill-split';
import { ChargePaymentService } from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
import { readPaymentGuards } from './read-payment-guards';
import { reservePaymentAttempt } from './reserve-payment-attempt';
import { SettleBillPaymentService } from './settle-bill-payment.service';
import type { MercadoPagoConfigService } from '../infrastructure/mercado-pago/mercado-pago-config.service';
import type { OfflinePaymentRecorderPort } from './ports/offline-payment-recorder.port';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';
import type { ApprovedChargeCompensationService } from './approved-charge-compensation.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (
      tx: { bill: { findUniqueOrThrow: (args: unknown) => unknown } },
      id: string,
    ) => tx.bill.findUniqueOrThrow({ where: { id } }),
  ),
}));
jest.mock('./reserve-payment-attempt', () => ({
  ...jest.requireActual<object>('./reserve-payment-attempt'),
  reservePaymentAttempt: jest.fn(
    (
      client: { paymentAttempt: { create: (args: unknown) => unknown } },
      input: unknown,
    ) => client.paymentAttempt.create({ data: input }),
  ),
}));
jest.mock('./attribute-tip', () => ({
  attributeTip: jest
    .fn()
    .mockResolvedValue({ tipStaffUserId: null, tipAgreementId: null }),
}));
jest.mock('./reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('./assert-no-active-terminal-charge', () => ({
  ...jest.requireActual<object>('./assert-no-active-terminal-charge'),
  assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./read-payment-guards', () => ({
  ...jest.requireActual<object>('./read-payment-guards'),
  readPaymentGuards: jest.fn(),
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

const d = (value: number) => new Prisma.Decimal(value);

const CLEAR_GUARDS = {
  activeChargeStatus: null,
  paymentInReview: false,
  idempotentPaymentExists: false,
  participant: null,
  inFlightAttempt: false,
};

describe('SettleBillPaymentService', () => {
  const compensateMock = jest.fn().mockResolvedValue(undefined);
  const approvedChargeCompensation = {
    execute: compensateMock,
  } as unknown as ApprovedChargeCompensationService;
  const attemptCreateMock = jest.fn();
  const attemptCreateManyMock = jest.fn().mockResolvedValue({ count: 1 });
  const attemptUpdateManyMock = jest.fn();
  const attemptUpdateMock = jest.fn();
  const attemptFindFirstMock = jest.fn().mockResolvedValue(null);
  const transactionMock = jest.fn();
  const paymentFindUniqueMock = jest.fn().mockResolvedValue(null);
  const billFindUniqueOrThrowMock = jest.fn();
  const prisma = {
    paymentAttempt: {
      create: attemptCreateMock,
      createMany: attemptCreateManyMock,
      updateMany: attemptUpdateManyMock,
      update: attemptUpdateMock,
      findFirst: attemptFindFirstMock,
    },
    payment: { findUnique: paymentFindUniqueMock },
    bill: { findUniqueOrThrow: billFindUniqueOrThrowMock },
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
    attemptCreateManyMock.mockResolvedValue({ count: 1 });
    paymentFindUniqueMock.mockReset().mockResolvedValue(null);
    billFindUniqueOrThrowMock.mockReset();
    transactionMock.mockReset();
    jest.mocked(readPaymentGuards).mockResolvedValue({ ...CLEAR_GUARDS });
    recordMock.mockResolvedValue({ providerReference: 'manual-ref-1' });
    service = new SettleBillPaymentService(
      prisma,
      offlinePaymentRecorder,
      chargePaymentService,
      finalizePaymentService,
      failPaymentService,
      approvedChargeCompensation,
    );
  });

  const openBill = {
    id: 'bill-1',
    status: BillStatus.OPEN,
    remainingAmount: d(23600),
    currency: 'CLP',
    restaurantId: 'restaurant-1',
  };

  const billRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'bill-1',
    tableSessionId: 'session-1',
    status: BillStatus.OPEN,
    subtotalAmount: d(23600),
    discountAmount: d(0),
    tipAmount: d(0),
    taxAmount: d(0),
    totalAmount: d(23600),
    remainingAmount: d(23600),
    ...overrides,
  });

  const paymentRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'payment-1',
    billId: 'bill-1',
    amount: d(11000),
    tipAmount: d(1000),
    currency: 'CLP',
    provider: 'MANUAL',
    providerReference: 'manual-ref-1',
    status: PaymentStatus.PAID,
    paidAt: new Date('2026-07-07T12:00:00.000Z'),
    ...overrides,
  });

  function buildTx(
    options: {
      bill?: Record<string, unknown>;
      payment?: Record<string, unknown>;
      existingPayment?: Record<string, unknown> | null;
    } = {},
  ) {
    const mocks = {
      attemptCreate: jest.fn().mockResolvedValue({}),
      attemptUpdateMany: jest.fn().mockResolvedValue({ count: 1 }),
      paymentCreate: jest.fn().mockResolvedValue(paymentRow(options.payment)),
      paymentFindUnique: jest
        .fn()
        .mockResolvedValue(options.existingPayment ?? null),
      billFindUniqueOrThrow: jest.fn().mockResolvedValue(billRow(options.bill)),
      billUpdate: jest.fn().mockResolvedValue({}),
      executeRaw: jest.fn().mockResolvedValue(1),
      queryRaw: jest.fn().mockResolvedValue([]),
    };
    const tx = {
      paymentAttempt: {
        create: mocks.attemptCreate,
        updateMany: mocks.attemptUpdateMany,
      },
      payment: {
        create: mocks.paymentCreate,
        findUnique: mocks.paymentFindUnique,
      },
      bill: {
        findUniqueOrThrow: mocks.billFindUniqueOrThrow,
        update: mocks.billUpdate,
      },
      restaurantTaxProviderAccount: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $executeRaw: mocks.executeRaw,
      $queryRaw: mocks.queryRaw,
    };

    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );

    return { tx, ...mocks };
  }

  describe('STAFF_OFFLINE', () => {
    it('settles a partial payment with tip in one transaction and leaves the bill partially paid', async () => {
      const { attemptCreate, paymentCreate } = buildTx();

      const result = await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(1000),
      );

      expect(result.status).toBe(PaymentStatus.PAID);
      expect(result.bill.status).toBe(BillStatus.PARTIALLY_PAID);
      expect(result.bill.totalAmount).toBe('24600');
      expect(result.bill.remainingAmount).toBe('13600');
      expect(transactionMock).toHaveBeenCalledTimes(1);
      expect(reservePaymentAttempt).not.toHaveBeenCalled();
      expect(resolveAvailableMock).not.toHaveBeenCalled();
      expect(paymentCreate).toHaveBeenCalledTimes(1);
      expect(attemptCreate).toHaveBeenCalledTimes(1);
      expect(reconcileBillSplit).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
      );
    });

    it('locks and reads the bill once and reuses that read for the balance update', async () => {
      const { tx, billFindUniqueOrThrow, billUpdate } = buildTx();

      await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(0),
      );

      expect(lockAndReadBill).toHaveBeenCalledTimes(1);
      expect(lockAndReadBill).toHaveBeenCalledWith(tx, 'bill-1');
      expect(billFindUniqueOrThrow).toHaveBeenCalledTimes(1);
      expect(billUpdate).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(lockAndReadBill).mock.invocationCallOrder[0],
      ).toBeLessThan(
        jest.mocked(readPaymentGuards).mock.invocationCallOrder[0],
      );
    });

    it('records the attempt as SUCCEEDED with the payment reference instead of reserving a PENDING one', async () => {
      const { attemptCreate, attemptUpdateMany, paymentCreate } = buildTx();

      await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(1000),
      );

      const attempt = (
        attemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      const payment = (
        paymentCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;

      expect(attempt).toMatchObject({
        billId: 'bill-1',
        provider: 'MANUAL',
        providerReference: 'manual-ref-1',
        status: PaymentAttemptStatus.SUCCEEDED,
      });
      expect(String(attempt.amount)).toBe('11000');
      expect(String(attempt.tipAmount)).toBe('1000');
      expect(attempt.id).toEqual(expect.any(String));
      expect(payment.providerReference).toBe(attempt.providerReference);
      expect(attemptUpdateMany).not.toHaveBeenCalled();
      expect(attemptCreateManyMock).not.toHaveBeenCalled();
    });

    it('passes the generated attempt id to the charge service', async () => {
      const { attemptCreate } = buildTx();
      const execute = jest.fn().mockResolvedValue({
        kind: 'SETTLED',
        approved: true,
        providerName: 'MANUAL',
        providerReference: 'manual-ref-1',
      });
      const spying = new SettleBillPaymentService(
        prisma,
        offlinePaymentRecorder,
        { execute } as unknown as ChargePaymentService,
        finalizePaymentService,
        failPaymentService,
        approvedChargeCompensation,
      );

      await spying.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(0),
      );

      const request = (
        execute.mock.calls[0] as [{ attemptId: string; channel: string }]
      )[0];
      const attempt = (
        attemptCreate.mock.calls[0] as [{ data: { id: string } }]
      )[0].data;

      expect(request.channel).toBe(PaymentChannel.STAFF_OFFLINE);
      expect(attempt.id).toBe(request.attemptId);
    });

    it('persists tip separately plus the collector method, cashier and source on the payment', async () => {
      const { paymentCreate } = buildTx();

      await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(1000),
        undefined,
        {
          staffUserId: 'staff-9',
          source: PaymentSource.CASHIER,
          method: PaymentMethod.VOUCHER,
        },
      );

      const data = (
        paymentCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;

      expect(String(data.amount)).toBe('11000');
      expect(String(data.tipAmount)).toBe('1000');
      expect(data).toMatchObject({
        method: PaymentMethod.VOUCHER,
        staffUserId: 'staff-9',
        source: 'CASHIER',
      });
    });

    it('settles the table session, the READY orders and the boleta once when the balance is fully paid', async () => {
      const { executeRaw } = buildTx({
        payment: { amount: d(23600) },
      });

      const result = await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(23600),
        d(0),
      );

      expect(result.bill.status).toBe(BillStatus.PAID);
      expect(result.bill.remainingAmount).toBe('0');
      expect(executeRaw).toHaveBeenCalledTimes(1);
      const statement = executeRaw.mock.calls[0][0] as Prisma.Sql;
      expect(statement.sql).toContain('UPDATE table_sessions');
      expect(statement.values).toEqual(
        expect.arrayContaining(['bill-1', 'session-1']),
      );
    });

    it('rejects payments above the remaining balance before opening a transaction', async () => {
      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(30000), d(0)),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PAYMENT_EXCEEDS_REMAINING',
          remainingAmount: '23600',
        },
      });

      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('rejects a tip larger than the amount paid before opening a transaction', async () => {
      await expect(
        service.execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          d(10000),
          d(10001),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'TIP_TOO_HIGH' },
      });

      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('rejects payments over a bill that is not payable', async () => {
      await expect(
        service.execute(
          PaymentChannel.STAFF_OFFLINE,
          { ...openBill, status: BillStatus.PAID },
          d(1000),
          d(0),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('re-checks the balance against the locked bill and records nothing when another payment got in first', async () => {
      const { paymentCreate, attemptCreate } = buildTx({
        bill: {
          status: BillStatus.PARTIALLY_PAID,
          totalAmount: d(23600),
          remainingAmount: d(5000),
        },
      });

      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(10000), d(0)),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PAYMENT_EXCEEDS_REMAINING',
          remainingAmount: '5000',
        },
      });

      expect(paymentCreate).not.toHaveBeenCalled();
      expect(attemptCreate).not.toHaveBeenCalled();
      expect(attemptCreateManyMock).not.toHaveBeenCalled();
    });

    it.each([BillStatus.ABANDONED, BillStatus.VOID, BillStatus.PAID])(
      'rejects a %s bill with the stable BILL_NOT_PAYABLE code before any transaction',
      async (status) => {
        await expect(
          service.execute(
            PaymentChannel.STAFF_OFFLINE,
            { ...openBill, status },
            d(1000),
            d(0),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'BILL_NOT_PAYABLE',
            message: 'La cuenta indicada no admite pagos en su estado actual.',
          },
        });

        expect(transactionMock).not.toHaveBeenCalled();
        expect(recordMock).not.toHaveBeenCalled();
      },
    );

    it('rejects when the locked bill is no longer payable', async () => {
      const { paymentCreate } = buildTx({
        bill: { status: BillStatus.PAID, remainingAmount: d(0) },
      });

      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(10000), d(0)),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(paymentCreate).not.toHaveBeenCalled();
    });

    it('refuses the payment while a Mercado Pago attempt for the bill is in review', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        paymentInReview: true,
      });
      const { paymentCreate, attemptCreate } = buildTx();

      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(10000), d(0)),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });

      expect(paymentCreate).not.toHaveBeenCalled();
      expect(attemptCreate).not.toHaveBeenCalled();
      expect(attemptFindFirstMock).not.toHaveBeenCalled();
    });

    it('does not book anything while a terminal charge is active on the bill', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        activeChargeStatus: TerminalChargeStatus.UNKNOWN,
      });
      const { paymentCreate, attemptCreate } = buildTx();

      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(10000), d(0)),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });

      expect(paymentCreate).not.toHaveBeenCalled();
      expect(attemptCreate).not.toHaveBeenCalled();
      expect(attemptCreateManyMock).not.toHaveBeenCalled();
    });

    it('reports an in-review attempt before an active terminal charge', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        activeChargeStatus: TerminalChargeStatus.SENT,
        paymentInReview: true,
      });
      buildTx();

      await expect(
        service.execute(PaymentChannel.STAFF_OFFLINE, openBill, d(10000), d(0)),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });
    });

    it('rejects without opening a transaction when the offline recorder does not approve the charge', async () => {
      const execute = jest.fn().mockResolvedValue({
        kind: 'SETTLED',
        approved: false,
        providerName: 'MANUAL',
        failureReason: 'Fondos insuficientes.',
      });
      const rejecting = new SettleBillPaymentService(
        prisma,
        offlinePaymentRecorder,
        { execute } as unknown as ChargePaymentService,
        finalizePaymentService,
        failPaymentService,
        approvedChargeCompensation,
      );

      await expect(
        rejecting.execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          d(10000),
          d(0),
        ),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_REJECTED' } });

      expect(transactionMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    describe('when the transaction fails after the attempt would have been reserved', () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      beforeEach(() => {
        errorSpy.mockImplementation();
      });

      afterAll(() => {
        errorSpy.mockRestore();
      });

      it('rethrows the original error and records one FAILED attempt with the same id', async () => {
        const failure = new ConflictException({
          message: 'Debes abrir tu caja antes de cobrar en efectivo.',
          code: 'CASH_SESSION_REQUIRED',
        });
        const { attemptCreate, paymentCreate } = buildTx();
        paymentCreate.mockRejectedValue(failure);

        await expect(
          service.execute(
            PaymentChannel.STAFF_OFFLINE,
            openBill,
            d(10000),
            d(0),
          ),
        ).rejects.toBe(failure);

        expect(attemptCreate).not.toHaveBeenCalled();
        expect(attemptCreateManyMock).toHaveBeenCalledTimes(1);
        expect(attemptCreateManyMock).toHaveBeenCalledWith({
          data: [
            expect.objectContaining({
              id: expect.any(String),
              billId: 'bill-1',
              provider: 'MANUAL',
              status: PaymentAttemptStatus.FAILED,
              failureReason: 'Debes abrir tu caja antes de cobrar en efectivo.',
            }),
          ],
          skipDuplicates: true,
        });
        expect(compensateMock).not.toHaveBeenCalled();
      });

      it('still rethrows the original error when the FAILED attempt cannot be recorded', async () => {
        const failure = new Error('payments down');
        const { paymentCreate } = buildTx();
        paymentCreate.mockRejectedValue(failure);
        attemptCreateManyMock.mockRejectedValue(new Error('db down'));

        await expect(
          service.execute(
            PaymentChannel.STAFF_OFFLINE,
            openBill,
            d(10000),
            d(0),
          ),
        ).rejects.toBe(failure);
      });

      it('does not run the compensation for a staff offline payment', async () => {
        transactionMock.mockRejectedValue(new Error('connection reset'));

        await expect(
          service.execute(
            PaymentChannel.STAFF_OFFLINE,
            openBill,
            d(10000),
            d(0),
          ),
        ).rejects.toThrow('connection reset');

        expect(compensateMock).not.toHaveBeenCalled();
      });

      it('maps a transaction timeout to a retryable 409', async () => {
        transactionMock.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('timeout', {
            code: 'P2028',
            clientVersion: 'test',
          }),
        );

        await expect(
          service.execute(
            PaymentChannel.STAFF_OFFLINE,
            openBill,
            d(10000),
            d(0),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'PAYMENT_BUSY' },
        });
      });
    });
  });

  describe('online channels', () => {
    it('marks the session PAYMENT_COMPLETED when the payment settles the full balance', async () => {
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      const { executeRaw, attemptUpdateMany } = buildTx({
        payment: { amount: d(23600) },
      });

      const result = await service.execute(
        PaymentChannel.QR_ONLINE,
        openBill,
        d(23600),
        d(0),
      );

      expect(result.bill.status).toBe(BillStatus.PAID);
      expect(result.bill.remainingAmount).toBe('0');
      expect(resolveAvailableMock).toHaveBeenCalledWith('restaurant-1');
      expect(attemptUpdateMany).toHaveBeenCalledTimes(1);
      expect(lockAndReadBill).toHaveBeenCalledTimes(1);

      const statement = executeRaw.mock.calls[0][0] as Prisma.Sql;
      expect(statement.sql).toContain('UPDATE table_sessions');
      expect(statement.values).toEqual(
        expect.arrayContaining(['bill-1', 'session-1']),
      );
    });

    it('records the failed attempt and rejects when the charge is not approved', async () => {
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      attemptUpdateManyMock.mockResolvedValue({ count: 1 });

      const rejectingChargePaymentService = {
        execute: jest.fn().mockResolvedValue({
          kind: 'SETTLED',
          approved: false,
          providerName: 'MERCADO_PAGO',
          failureReason: 'Fondos insuficientes.',
        }),
      } as unknown as ChargePaymentService;
      const rejectingService = new SettleBillPaymentService(
        prisma,
        offlinePaymentRecorder,
        rejectingChargePaymentService,
        finalizePaymentService,
        failPaymentService,
        approvedChargeCompensation,
      );

      await expect(
        rejectingService.execute(
          PaymentChannel.QR_ONLINE,
          openBill,
          d(10000),
          d(0),
          { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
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
        approvedChargeCompensation,
      );

      await expect(
        pendingService.execute(
          PaymentChannel.QR_ONLINE,
          openBill,
          d(10000),
          d(500),
          { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
        ),
      ).rejects.toThrow(/en revision/);

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({ tipAmount: d(500) }),
      });
      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
        data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('asks the reservation to refuse a new charge while a Mercado Pago attempt for the same bill is in review', async () => {
      jest.mocked(reservePaymentAttempt).mockRejectedValueOnce(
        new ConflictException({
          message: 'Tu pago anterior sigue en revision.',
          code: 'PAYMENT_IN_REVIEW',
        }),
      );

      await expect(
        service.execute(PaymentChannel.QR_ONLINE, openBill, d(10000), d(0)),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });

      expect(reservePaymentAttempt).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({ checkPaymentInReview: true }),
      );
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(attemptFindFirstMock).not.toHaveBeenCalled();
    });

    it('forwards the checkout payload to the charge service for QR_ONLINE', async () => {
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      attemptUpdateManyMock.mockResolvedValue({ count: 1 });

      const chargeExecuteMock = jest.fn().mockResolvedValue({
        kind: 'SETTLED',
        approved: false,
        providerName: 'MERCADO_PAGO',
        failureReason: 'La tarjeta no tiene saldo suficiente.',
      });
      const spyingService = new SettleBillPaymentService(
        prisma,
        offlinePaymentRecorder,
        { execute: chargeExecuteMock } as unknown as ChargePaymentService,
        finalizePaymentService,
        failPaymentService,
        approvedChargeCompensation,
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
          d(10000),
          d(0),
          checkout,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(chargeExecuteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: PaymentChannel.QR_ONLINE,
          checkout,
        }),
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

      it('refunds a gateway charge approved while the bill got abandoned and leaves the bill untouched', async () => {
        const { billUpdate, executeRaw } = buildTx({
          bill: { status: BillStatus.ABANDONED },
        });
        const buildService = new SettleBillPaymentService(
          prisma,
          offlinePaymentRecorder,
          {
            execute: jest.fn().mockResolvedValue({
              kind: 'SETTLED',
              approved: true,
              providerName: 'MERCADO_PAGO',
              providerReference: 'ORD02',
            }),
          } as unknown as ChargePaymentService,
          finalizePaymentService,
          failPaymentService,
          approvedChargeCompensation,
        );

        await expect(
          buildService.execute(
            PaymentChannel.QR_ONLINE,
            openBill,
            d(10000),
            d(0),
            { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'BILL_NOT_PAYABLE' },
        });

        expect(billUpdate).not.toHaveBeenCalled();
        expect(executeRaw).not.toHaveBeenCalled();
        expect(compensateMock).toHaveBeenCalledTimes(1);
        expect(compensateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            attemptId: 'attempt-1',
            billId: 'bill-1',
            charge: expect.objectContaining({ providerReference: 'ORD02' }),
          }),
        );
      });

      it('hands the approved gateway charge to the compensation service and rethrows the original error', async () => {
        const failure = new Error('connection reset');
        transactionMock.mockRejectedValue(failure);
        const buildService = new SettleBillPaymentService(
          prisma,
          offlinePaymentRecorder,
          {
            execute: jest.fn().mockResolvedValue({
              kind: 'SETTLED',
              approved: true,
              providerName: 'MERCADO_PAGO',
              providerReference: 'ORD01',
            }),
          } as unknown as ChargePaymentService,
          finalizePaymentService,
          failPaymentService,
          approvedChargeCompensation,
        );

        await expect(
          buildService.execute(
            PaymentChannel.QR_ONLINE,
            openBill,
            d(10000),
            d(0),
            { cardToken: 't', paymentMethodId: 'visa', installments: 1 },
          ),
        ).rejects.toBe(failure);

        expect(attemptUpdateManyMock).not.toHaveBeenCalled();
        expect(compensateMock).toHaveBeenCalledTimes(1);
        expect(compensateMock).toHaveBeenCalledWith({
          attemptId: 'attempt-1',
          billId: 'bill-1',
          restaurantId: 'restaurant-1',
          amount: d(10000),
          currency: 'CLP',
          charge: expect.objectContaining({
            providerName: 'MERCADO_PAGO',
            providerReference: 'ORD01',
          }),
          error: failure,
        });
      });
    });
  });

  describe('Idempotency-Key', () => {
    const KEY = 'pay-key-0001';
    const REFERENCE = 'manual-idem-bill-1-pay-key-0001';
    const collector = {
      staffUserId: 'staff-9',
      source: PaymentSource.CASHIER,
      method: PaymentMethod.CASH,
      idempotencyKey: KEY,
    };
    const booked = paymentRow({
      providerReference: REFERENCE,
      staffUserId: 'staff-9',
    });
    const billNow = {
      id: 'bill-1',
      status: BillStatus.PAID,
      subtotalAmount: d(11000),
      discountAmount: d(0),
      tipAmount: d(1000),
      totalAmount: d(11000),
      remainingAmount: d(0),
    };
    const run = (
      bill: Parameters<SettleBillPaymentService['execute']>[1] = openBill,
      amount = 10000,
      tip = 1000,
    ) =>
      service.execute(
        PaymentChannel.STAFF_OFFLINE,
        bill,
        d(amount),
        d(tip),
        undefined,
        collector,
      );

    it('asks the guards statement about the deterministic reference and never looks the payment up separately before the transaction', async () => {
      buildTx();

      await run();

      expect(readPaymentGuards).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
        {
          idempotentPayment: {
            provider: 'MANUAL',
            providerReference: REFERENCE,
          },
        },
      );
      expect(paymentFindUniqueMock).not.toHaveBeenCalled();
    });

    it('replays the booked payment found under the bill lock without writing anything', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        idempotentPaymentExists: true,
      });
      const { paymentCreate, attemptCreate, billUpdate } = buildTx({
        existingPayment: booked,
        bill: { ...billNow, status: BillStatus.PARTIALLY_PAID },
      });

      const result = await run();

      expect(result).toMatchObject({
        paymentId: 'payment-1',
        amount: '11000',
        bill: { status: BillStatus.PARTIALLY_PAID },
      });
      expect(paymentCreate).not.toHaveBeenCalled();
      expect(attemptCreate).not.toHaveBeenCalled();
      expect(billUpdate).not.toHaveBeenCalled();
      expect(attemptCreateManyMock).not.toHaveBeenCalled();
    });

    it('replays before the in-review and terminal charge guards', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        activeChargeStatus: TerminalChargeStatus.SENT,
        paymentInReview: true,
        idempotentPaymentExists: true,
      });
      buildTx({ existingPayment: booked, bill: billNow });

      await expect(run()).resolves.toMatchObject({ paymentId: 'payment-1' });
    });

    it('returns the booked payment when the bill is already closed by the original request', async () => {
      paymentFindUniqueMock.mockResolvedValue(booked);
      billFindUniqueOrThrowMock.mockResolvedValue(billNow);

      const result = await run({
        ...openBill,
        status: BillStatus.PAID,
        remainingAmount: d(0),
      });

      expect(result).toMatchObject({
        paymentId: 'payment-1',
        amount: '11000',
        bill: { status: BillStatus.PAID, remainingAmount: '0' },
      });
      expect(paymentFindUniqueMock).toHaveBeenCalledWith({
        where: {
          provider_providerReference: {
            provider: 'MANUAL',
            providerReference: REFERENCE,
          },
        },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('rejects a key reused with a different amount', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        idempotentPaymentExists: true,
      });
      const { paymentCreate } = buildTx({ existingPayment: booked });

      await expect(run(openBill, 5000, 0)).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' },
      });
      expect(paymentCreate).not.toHaveBeenCalled();
    });

    it('rejects a key reused by another cashier', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        idempotentPaymentExists: true,
      });
      buildTx({ existingPayment: { ...booked, staffUserId: 'staff-1' } });

      await expect(run()).rejects.toMatchObject({
        response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' },
      });
    });

    it('stores the key as a deterministic provider reference on the payment and on the attempt', async () => {
      recordMock.mockResolvedValue({ providerReference: 'manual-random' });
      const { paymentCreate, attemptCreate } = buildTx();

      await run();

      const payment = (
        paymentCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      const attempt = (
        attemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;

      expect(payment.providerReference).toBe(REFERENCE);
      expect(attempt.providerReference).toBe(REFERENCE);
    });

    it('returns the booked payment when the transaction fails because a concurrent request already paid the bill', async () => {
      paymentFindUniqueMock.mockResolvedValue(booked);
      billFindUniqueOrThrowMock.mockResolvedValue(billNow);
      buildTx({ bill: { status: BillStatus.PAID, remainingAmount: d(0) } });

      const result = await run();

      expect(result).toMatchObject({ paymentId: 'payment-1' });
    });

    it('rethrows the original error when nothing was booked under the key', async () => {
      buildTx({ bill: { status: BillStatus.PAID, remainingAmount: d(0) } });

      await expect(run()).rejects.toBeInstanceOf(ConflictException);
    });

    it('never looks up a payment when no key is sent', async () => {
      transactionMock.mockRejectedValue(new Error('boom'));

      await expect(
        service.execute(
          PaymentChannel.STAFF_OFFLINE,
          openBill,
          d(10000),
          d(0),
          undefined,
          { ...collector, idempotencyKey: undefined },
        ),
      ).rejects.toThrow('boom');
      expect(paymentFindUniqueMock).not.toHaveBeenCalled();
    });

    it('passes no reference to the guards statement when no key is sent', async () => {
      buildTx();

      await service.execute(
        PaymentChannel.STAFF_OFFLINE,
        openBill,
        d(10000),
        d(0),
        undefined,
        { ...collector, idempotencyKey: undefined },
      );

      expect(readPaymentGuards).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
        { idempotentPayment: undefined },
      );
    });
  });
});
