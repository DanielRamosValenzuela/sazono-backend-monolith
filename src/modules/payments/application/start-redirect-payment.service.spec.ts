import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import {
  BillStatus,
  BillSplitParticipantStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentGatewayProvider,
  Prisma,
  TableSessionStatus,
  TableStatus,
  TerminalChargeStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import { assertNoRejectedAttemptBurst } from './assert-no-rejected-attempt-burst';
import { FailPaymentService } from './fail-payment.service';
import { type PaymentGuards, readPaymentGuards } from './read-payment-guards';
import { StartRedirectPaymentService } from './start-redirect-payment.service';
import type {
  PaymentGatewayResolverPort,
  ResolvedPaymentGateway,
} from './ports/payment-gateway-resolver.port';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(),
}));
jest.mock('./read-payment-guards', () => ({
  ...jest.requireActual<object>('./read-payment-guards'),
  readPaymentGuards: jest.fn(),
}));
jest.mock('./assert-no-rejected-attempt-burst', () => ({
  assertNoRejectedAttemptBurst: jest.fn().mockResolvedValue(undefined),
}));

const CLEAR_GUARDS: PaymentGuards = {
  activeChargeStatus: null,
  paymentInReview: false,
  idempotentPaymentExists: false,
  participant: null,
  inFlightAttempt: false,
};

describe('StartRedirectPaymentService', () => {
  const tableFindUniqueMock = jest.fn();
  const orderFindUniqueMock = jest.fn();
  const tableSessionFindFirstMock = jest.fn();
  const billSplitParticipantFindUniqueMock = jest.fn();
  const billSplitFindFirstMock = jest.fn().mockResolvedValue(null);
  const attemptCreateMock = jest.fn();
  const attemptUpdateMock = jest.fn();
  const attemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
  const tx = { paymentAttempt: { create: attemptCreateMock } };
  let transactionQueue: Promise<unknown> = Promise.resolve();
  const prisma = {
    table: { findUnique: tableFindUniqueMock },
    order: { findUnique: orderFindUniqueMock },
    tableSession: { findFirst: tableSessionFindFirstMock },
    billSplitParticipant: { findUnique: billSplitParticipantFindUniqueMock },
    billSplit: { findFirst: billSplitFindFirstMock },
    billDiscount: { findMany: jest.fn().mockResolvedValue([]) },
    paymentAttempt: {
      create: attemptCreateMock,
      update: attemptUpdateMock,
      updateMany: attemptUpdateManyMock,
    },
    $transaction: jest.fn((callback: (client: unknown) => Promise<unknown>) => {
      const run = transactionQueue.then(() => callback(tx));
      transactionQueue = run.catch(() => undefined);

      return run;
    }),
  } as unknown as PrismaService;

  const lockedBill = (
    remaining: number,
    status: BillStatus = BillStatus.OPEN,
  ) => ({
    id: 'bill-1',
    status,
    remainingAmount: new Prisma.Decimal(remaining),
  });

  const resolveAvailableMock = jest.fn();
  const paymentGatewayResolver: PaymentGatewayResolverPort = {
    resolveAvailable: resolveAvailableMock,
    hasConnectedAccount: jest.fn().mockResolvedValue(false),
  };

  const failPaymentService = new FailPaymentService();
  const failExecuteSpy = jest.spyOn(failPaymentService, 'execute');

  let service: StartRedirectPaymentService;

  const chargeMock = jest.fn();
  const transbankGateway: ResolvedPaymentGateway = {
    provider: PaymentGatewayProvider.TRANSBANK,
    gateway: {
      providerName: 'TRANSBANK',
      checkoutMode: 'redirect',
      charge: chargeMock,
      getPayment: jest.fn(),
    },
    accountId: 'account-1',
    publicKey: null,
    environment: 'integration',
    checkoutMode: 'redirect',
    displayPriority: 0,
    credentials: { childCommerceCode: '597055555536' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    transactionQueue = Promise.resolve();
    jest.mocked(readPaymentGuards).mockResolvedValue({ ...CLEAR_GUARDS });
    jest.mocked(lockAndReadBill).mockResolvedValue(lockedBill(23600) as never);
    jest.mocked(assertNoRejectedAttemptBurst).mockResolvedValue(undefined);
    resolveAvailableMock.mockResolvedValue([transbankGateway]);
    service = new StartRedirectPaymentService(
      prisma,
      paymentGatewayResolver,
      failPaymentService,
    );
  });

  const table = { id: 'table-1', status: TableStatus.OCCUPIED };

  describe('startForQrOrder', () => {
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
        restaurant: { currency: 'CLP' },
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

    it('creates a PENDING attempt, calls charge, persists the token and returns the redirect payload', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      const expiresAt = new Date('2026-07-27T12:10:00.000Z');
      chargeMock.mockResolvedValue({
        kind: 'REDIRECT',
        providerReference: 'tbk-token-1',
        redirectUrl: 'https://webpay3gint.transbank.cl/init',
        method: 'POST',
        fields: { token_ws: 'tbk-token-1' },
        expiresAt,
      });

      const result = await service.startForQrOrder('qr-token-1', 'order-1', {
        provider: PaymentGatewayProvider.TRANSBANK,
        tipAmount: '0',
      });

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'order-1',
          billId: 'bill-1',
          amount: expect.any(Prisma.Decimal),
          tipAmount: expect.any(Prisma.Decimal),
          provider: 'TRANSBANK',
          status: PaymentAttemptStatus.PENDING,
        }),
      });
      expect(chargeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          restaurantId: 'restaurant-1',
          attemptId: 'attempt-1',
          externalReference: 'attempt-1',
          credentials: { childCommerceCode: '597055555536' },
        }),
      );
      expect(attemptUpdateMock).toHaveBeenCalledWith({
        where: { id: 'attempt-1' },
        data: { providerReference: 'tbk-token-1' },
      });
      expect(result).toEqual({
        attemptId: 'attempt-1',
        provider: PaymentGatewayProvider.TRANSBANK,
        redirectUrl: 'https://webpay3gint.transbank.cl/init',
        method: 'POST',
        fields: { token_ws: 'tbk-token-1' },
        expiresAt: expiresAt.toISOString(),
      });
    });

    it.each([TableSessionStatus.CLOSED, TableSessionStatus.ABANDONED])(
      'rejects with TABLE_SESSION_CLOSED when the session is %s and creates no attempt',
      async (sessionStatus) => {
        tableFindUniqueMock.mockResolvedValue(table);
        orderFindUniqueMock.mockResolvedValue({
          ...awaitingOrder,
          tableSession: { tableId: 'table-1', status: sessionStatus },
        });

        await expect(
          service.startForQrOrder('qr-token-1', 'order-1', {
            provider: PaymentGatewayProvider.TRANSBANK,
          }),
        ).rejects.toMatchObject({
          response: { code: 'TABLE_SESSION_CLOSED' },
        });

        expect(attemptCreateMock).not.toHaveBeenCalled();
        expect(chargeMock).not.toHaveBeenCalled();
      },
    );

    it('rejects when the requested provider has no connected redirect gateway', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      resolveAvailableMock.mockResolvedValue([]);

      await expect(
        service.startForQrOrder('qr-token-1', 'order-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('fails the attempt and throws when the gateway settles instead of redirecting', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(awaitingOrder);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
      chargeMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'REJECTED',
        failureReason: 'Este restaurante no tiene un codigo de comercio.',
      });

      await expect(
        service.startForQrOrder('qr-token-1', 'order-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(failExecuteSpy).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          attemptId: 'attempt-1',
          failureReason: 'Este restaurante no tiene un codigo de comercio.',
        }),
      );
    });

    it('rejects paying an order that is not awaiting payment', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue({
        ...awaitingOrder,
        status: OrderStatus.ROUTED,
      });

      await expect(
        service.startForQrOrder('qr-token-1', 'order-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });
  });

  describe('startForQrBill', () => {
    const activeSession = {
      bill: {
        id: 'bill-1',
        status: BillStatus.OPEN,
        remainingAmount: new Prisma.Decimal(23600),
      },
      branch: {
        restaurantId: 'restaurant-1',
        restaurant: { currency: 'CLP' },
      },
    };

    it('starts a redirect payment for the open bill of the table', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-2' });
      const expiresAt = new Date('2026-07-27T12:10:00.000Z');
      chargeMock.mockResolvedValue({
        kind: 'REDIRECT',
        providerReference: 'tbk-token-2',
        redirectUrl: 'https://webpay3gint.transbank.cl/init',
        method: 'POST',
        fields: { token_ws: 'tbk-token-2' },
        expiresAt,
      });

      const result = await service.startForQrBill('qr-token-1', {
        provider: PaymentGatewayProvider.TRANSBANK,
        amount: '10000',
        tipAmount: '1000',
      });

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          billId: 'bill-1',
          amount: new Prisma.Decimal(11000),
          tipAmount: new Prisma.Decimal(1000),
          provider: 'TRANSBANK',
        }),
      });
      expect(result.attemptId).toBe('attempt-2');
    });

    it('rejects a bill that is no longer payable with BILL_NOT_PAYABLE', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue({
        ...activeSession,
        bill: { ...activeSession.bill, status: BillStatus.ABANDONED },
      });

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'BILL_NOT_PAYABLE',
          message: 'La cuenta indicada no admite pagos en su estado actual.',
        },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects an amount above the remaining balance', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '99999',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_EXCEEDS_REMAINING' },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('does not start a redirect while a terminal charge is active on the bill', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        activeChargeStatus: TerminalChargeStatus.SENT,
      });

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    });

    it('blocks a partial payment while the bill has an active split', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);
      billSplitFindFirstMock.mockResolvedValueOnce({ id: 'split-1' });

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SPLIT_ACTIVE_PARTIAL_BLOCKED' },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    });

    it('does not look for splits when the full balance is paid', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-3' });
      chargeMock.mockResolvedValue({
        kind: 'REDIRECT',
        providerReference: 'tbk-token-3',
        redirectUrl: 'https://webpay3gint.transbank.cl/init',
        method: 'POST',
        fields: { token_ws: 'tbk-token-3' },
        expiresAt: new Date('2026-07-27T12:10:00.000Z'),
      });

      await service.startForQrBill('qr-token-1', {
        provider: PaymentGatewayProvider.TRANSBANK,
        amount: '23600',
      });

      expect(billSplitFindFirstMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).toHaveBeenCalledTimes(1);
    });

    it('rejects a negative tip', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(activeSession);

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
          tipAmount: '-100',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });
  });

  describe('startForSplitParticipant', () => {
    const participant = {
      id: 'participant-1',
      billSplitId: 'split-1',
      status: BillSplitParticipantStatus.PENDING,
      allocatedAmount: new Prisma.Decimal(11800),
      paidAmount: new Prisma.Decimal(0),
      billSplit: {
        bill: {
          id: 'bill-1',
          status: BillStatus.OPEN,
          remainingAmount: new Prisma.Decimal(11800),
          branch: {
            restaurantId: 'restaurant-1',
            restaurant: { currency: 'CLP' },
          },
        },
      },
    };

    beforeEach(() => {
      jest
        .mocked(lockAndReadBill)
        .mockResolvedValue(lockedBill(11800) as never);
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: {
          status: BillSplitParticipantStatus.PENDING,
          allocatedAmount: new Prisma.Decimal(11800),
          paidAmount: new Prisma.Decimal(0),
        },
      });
    });

    it('rejects a split whose bill is no longer payable with BILL_NOT_PAYABLE', async () => {
      billSplitParticipantFindUniqueMock.mockResolvedValue({
        ...participant,
        billSplit: {
          bill: { ...participant.billSplit.bill, status: BillStatus.VOID },
        },
      });

      await expect(
        service.startForSplitParticipant('participant-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'BILL_NOT_PAYABLE',
          message: 'La cuenta asociada al split ya no admite pagos.',
        },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('refuses a stale split link whose share exceeds what the bill still owes', async () => {
      billSplitParticipantFindUniqueMock.mockResolvedValue({
        ...participant,
        billSplit: {
          bill: {
            ...participant.billSplit.bill,
            remainingAmount: new Prisma.Decimal(5000),
          },
        },
      });

      await expect(
        service.startForSplitParticipant('participant-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SPLIT_OUT_OF_SYNC', remainingAmount: '5000' },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    });

    it('starts a redirect payment for the pending part of the participant', async () => {
      billSplitParticipantFindUniqueMock.mockResolvedValue(participant);
      attemptCreateMock.mockResolvedValue({ id: 'attempt-3' });
      const expiresAt = new Date('2026-07-27T12:10:00.000Z');
      chargeMock.mockResolvedValue({
        kind: 'REDIRECT',
        providerReference: 'tbk-token-3',
        redirectUrl: 'https://webpay3gint.transbank.cl/init',
        method: 'POST',
        fields: { token_ws: 'tbk-token-3' },
        expiresAt,
      });

      const result = await service.startForSplitParticipant(
        'participant-token-1',
        { provider: PaymentGatewayProvider.TRANSBANK },
      );

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          billId: 'bill-1',
          billSplitParticipantId: 'participant-1',
          amount: new Prisma.Decimal(11800),
          tipAmount: new Prisma.Decimal(0),
        }),
      });
      expect(result.attemptId).toBe('attempt-3');
    });

    it.each([
      BillSplitParticipantStatus.PAID,
      BillSplitParticipantStatus.CANCELLED,
    ])(
      'refuses a %s participant with the stable PARTICIPANT_NOT_PAYABLE code',
      async (status) => {
        billSplitParticipantFindUniqueMock.mockResolvedValue({
          ...participant,
          status,
        });

        await expect(
          service.startForSplitParticipant('participant-token-1', {
            provider: PaymentGatewayProvider.TRANSBANK,
          }),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'PARTICIPANT_NOT_PAYABLE',
            message: 'Este participante ya completó su pago o fue cancelado.',
          },
        });
        expect(attemptCreateMock).not.toHaveBeenCalled();
      },
    );

    it('rejects a participant that has no pending balance', async () => {
      billSplitParticipantFindUniqueMock.mockResolvedValue({
        ...participant,
        paidAmount: new Prisma.Decimal(11800),
      });

      await expect(
        service.startForSplitParticipant('participant-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });
  });

  describe('atomic reservation shared with Mercado Pago', () => {
    const redirect = (token: string) => ({
      kind: 'REDIRECT',
      providerReference: token,
      redirectUrl: 'https://webpay3gint.transbank.cl/init',
      method: 'POST',
      fields: { token_ws: token },
      expiresAt: new Date('2026-07-27T12:10:00.000Z'),
    });
    const order = {
      id: 'order-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      status: OrderStatus.AWAITING_PAYMENT,
      tableSession: { tableId: 'table-1', status: TableSessionStatus.OPEN },
      branch: {
        restaurantId: 'restaurant-1',
        restaurant: { currency: 'CLP' },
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
    const billSession = {
      bill: {
        id: 'bill-1',
        status: BillStatus.OPEN,
        remainingAmount: new Prisma.Decimal(23600),
      },
      branch: {
        restaurantId: 'restaurant-1',
        restaurant: { currency: 'CLP' },
      },
    };

    const trackCreatedAttempts = () => {
      let counter = 0;
      attemptCreateMock.mockImplementation(() => {
        counter += 1;

        return Promise.resolve({ id: `attempt-${counter}` });
      });
      jest.mocked(readPaymentGuards).mockImplementation(() =>
        Promise.resolve({
          ...CLEAR_GUARDS,
          inFlightAttempt: attemptCreateMock.mock.calls.length > 0,
        }),
      );
    };

    it('lets only one of two simultaneous starts for the same order reach Transbank', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      orderFindUniqueMock.mockResolvedValue(order);
      trackCreatedAttempts();
      chargeMock.mockResolvedValue(redirect('tbk-token-a'));

      const results = await Promise.allSettled([
        service.startForQrOrder('qr-token-1', 'order-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
        service.startForQrOrder('qr-token-1', 'order-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const rejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      expect(rejected?.reason).toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });
      expect(attemptCreateMock).toHaveBeenCalledTimes(1);
      expect(chargeMock).toHaveBeenCalledTimes(1);
    });

    it('lets only one of two simultaneous starts for the same split participant reach Transbank', async () => {
      billSplitParticipantFindUniqueMock.mockResolvedValue({
        id: 'participant-1',
        billSplitId: 'split-1',
        status: BillSplitParticipantStatus.PENDING,
        allocatedAmount: new Prisma.Decimal(11800),
        paidAmount: new Prisma.Decimal(0),
        billSplit: {
          bill: {
            id: 'bill-1',
            status: BillStatus.OPEN,
            remainingAmount: new Prisma.Decimal(11800),
            branch: {
              restaurantId: 'restaurant-1',
              restaurant: { currency: 'CLP' },
            },
          },
        },
      });
      jest
        .mocked(lockAndReadBill)
        .mockResolvedValue(lockedBill(11800) as never);
      let created = 0;
      attemptCreateMock.mockImplementation(() => {
        created += 1;

        return Promise.resolve({ id: `attempt-${created}` });
      });
      jest.mocked(readPaymentGuards).mockImplementation(() =>
        Promise.resolve({
          ...CLEAR_GUARDS,
          participant: {
            status: BillSplitParticipantStatus.PENDING,
            allocatedAmount: new Prisma.Decimal(11800),
            paidAmount: new Prisma.Decimal(0),
          },
          inFlightAttempt: created > 0,
        }),
      );
      chargeMock.mockResolvedValue(redirect('tbk-token-b'));

      const results = await Promise.allSettled([
        service.startForSplitParticipant('participant-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
        service.startForSplitParticipant('participant-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
        }),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      expect(rejected?.reason).toMatchObject({
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });
      expect(chargeMock).toHaveBeenCalledTimes(1);
    });

    it('refuses a start that fit when the balance was read but no longer fits once the bill is locked', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(billSession);
      jest.mocked(lockAndReadBill).mockResolvedValue(lockedBill(5000) as never);

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '23600',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PAYMENT_EXCEEDS_REMAINING',
          remainingAmount: '5000',
        },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    });

    it('refuses a start when the bill was paid or abandoned between the read and the lock', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(billSession);
      jest
        .mocked(lockAndReadBill)
        .mockResolvedValue(lockedBill(0, BillStatus.PAID) as never);

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({ response: { code: 'BILL_NOT_PAYABLE' } });
      expect(chargeMock).not.toHaveBeenCalled();
    });

    it('does not block two diners paying different parts of the same bill at the same time', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(billSession);
      trackCreatedAttempts();
      jest.mocked(readPaymentGuards).mockResolvedValue({ ...CLEAR_GUARDS });
      chargeMock.mockResolvedValue(redirect('tbk-token-c'));

      const results = await Promise.allSettled([
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '5000',
        }),
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '6000',
        }),
      ]);

      expect(results.every((result) => result.status === 'fulfilled')).toBe(
        true,
      );
      expect(attemptCreateMock).toHaveBeenCalledTimes(2);
      expect(readPaymentGuards).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
        expect.objectContaining({ inFlight: undefined }),
      );
    });

    it('refuses to start while a payment of the bill is in review', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(billSession);
      jest
        .mocked(readPaymentGuards)
        .mockResolvedValue({ ...CLEAR_GUARDS, paymentInReview: true });

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('stops with the 429 brake before locking anything when the bill has too many rejected attempts', async () => {
      tableFindUniqueMock.mockResolvedValue(table);
      tableSessionFindFirstMock.mockResolvedValue(billSession);
      jest
        .mocked(assertNoRejectedAttemptBurst)
        .mockRejectedValueOnce(
          new HttpException(
            { statusCode: 429, code: 'PAYMENT_TEMPORARILY_BLOCKED' },
            429,
          ),
        );

      await expect(
        service.startForQrBill('qr-token-1', {
          provider: PaymentGatewayProvider.TRANSBANK,
          amount: '1000',
        }),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'PAYMENT_TEMPORARILY_BLOCKED' },
      });
      expect(assertNoRejectedAttemptBurst).toHaveBeenCalledWith(
        expect.anything(),
        'bill-1',
      );
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(chargeMock).not.toHaveBeenCalled();
    });
  });
});
