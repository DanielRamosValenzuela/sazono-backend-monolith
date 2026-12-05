import { ConflictException } from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { ChargePaymentService } from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import { FinalizePaymentService } from './finalize-payment.service';
import { PayBillSplitParticipantService } from './pay-bill-split-participant.service';
import type { OfflinePaymentRecorderPort } from './ports/offline-payment-recorder.port';
import { reservePaymentAttempt } from './reserve-payment-attempt';
import type { ApprovedChargeCompensationService } from './approved-charge-compensation.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn().mockResolvedValue({ id: 'bill-1' }),
}));
jest.mock('./reserve-payment-attempt', () => ({
  PARTICIPANT_NOT_PAYABLE_BODY: jest.requireActual<{
    PARTICIPANT_NOT_PAYABLE_BODY: unknown;
  }>('./reserve-payment-attempt').PARTICIPANT_NOT_PAYABLE_BODY,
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

describe('PayBillSplitParticipantService', () => {
  const compensateMock = jest.fn().mockResolvedValue(undefined);
  const approvedChargeCompensation = {
    execute: compensateMock,
  } as unknown as ApprovedChargeCompensationService;
  const participantFindUniqueMock = jest.fn();
  const attemptCreateMock = jest.fn();
  const attemptUpdateMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    billSplitParticipant: { findUnique: participantFindUniqueMock },
    paymentAttempt: {
      create: attemptCreateMock,
      updateMany: attemptUpdateMock,
      findFirst: attemptFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const offlinePaymentRecorder: OfflinePaymentRecorderPort = {
    providerName: 'MANUAL',
    record: jest.fn(),
  };
  const chargeExecuteMock = jest.fn();
  const chargePaymentService = {
    execute: chargeExecuteMock,
  } as unknown as ChargePaymentService;

  let service: PayBillSplitParticipantService;

  beforeEach(() => {
    jest.clearAllMocks();
    attemptFindFirstMock.mockResolvedValue(null);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
    attemptUpdateMock.mockResolvedValue({});
    participantFindUniqueMock.mockResolvedValue({
      id: 'participant-1',
      billSplitId: 'split-1',
      status: BillSplitParticipantStatus.PENDING,
      allocatedAmount: new Prisma.Decimal(5000),
      paidAmount: new Prisma.Decimal(0),
      billSplit: {
        bill: {
          id: 'bill-1',
          status: BillStatus.OPEN,
          branch: {
            restaurantId: 'restaurant-1',
            restaurant: { currency: 'CLP' },
          },
        },
      },
    });
    service = new PayBillSplitParticipantService(
      prisma,
      offlinePaymentRecorder,
      chargePaymentService,
      new FinalizePaymentService(),
      new FailPaymentService(),
      approvedChargeCompensation,
    );
  });

  const dto = {
    tipAmount: '300',
    cardToken: 't',
    paymentMethodId: 'visa',
    installments: 1,
  } as never;

  it('rejects a participant whose bill was abandoned with BILL_NOT_PAYABLE before charging', async () => {
    participantFindUniqueMock.mockResolvedValue({
      id: 'participant-1',
      billSplitId: 'split-1',
      status: BillSplitParticipantStatus.PENDING,
      allocatedAmount: new Prisma.Decimal(5000),
      paidAmount: new Prisma.Decimal(0),
      billSplit: {
        bill: {
          id: 'bill-1',
          status: BillStatus.ABANDONED,
          branch: {
            restaurantId: 'restaurant-1',
            restaurant: { currency: 'CLP' },
          },
        },
      },
    });

    await expect(service.execute('token', dto)).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'BILL_NOT_PAYABLE',
        message: 'La cuenta asociada al split ya no admite pagos.',
      },
    });
    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it('keeps the attempt PENDING bound to the participant and credits nothing when the charge is pending', async () => {
    chargeExecuteMock.mockResolvedValue({
      kind: 'PENDING',
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    });

    await expect(service.execute('token', dto)).rejects.toThrow(/en revision/);

    expect(reservePaymentAttempt).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        tipAmount: new Prisma.Decimal(300),
        participant: { id: 'participant-1', paidAmount: new Prisma.Decimal(0) },
      }),
    );
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('asks the reservation to refuse a new charge while a Mercado Pago attempt for the bill is in review', async () => {
    jest.mocked(reservePaymentAttempt).mockRejectedValueOnce(
      new ConflictException({
        message: 'Tu pago anterior sigue en revision.',
        code: 'PAYMENT_IN_REVIEW',
      }),
    );

    await expect(service.execute('token', dto)).rejects.toMatchObject({
      response: { code: 'PAYMENT_IN_REVIEW' },
    });

    expect(reservePaymentAttempt).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ checkPaymentInReview: true }),
    );
    expect(attemptCreateMock).not.toHaveBeenCalled();
    expect(chargeExecuteMock).not.toHaveBeenCalled();
    expect(attemptFindFirstMock).not.toHaveBeenCalled();
  });

  it('does not charge when the reservation finds the split out of sync or another tap in flight', async () => {
    jest.mocked(reservePaymentAttempt).mockRejectedValueOnce(
      new ConflictException({
        message: 'Ya hay un pago en curso para esta cuenta.',
        code: 'PAYMENT_IN_PROGRESS',
      }),
    );

    await expect(service.execute('token', dto)).rejects.toMatchObject({
      response: { code: 'PAYMENT_IN_PROGRESS' },
    });

    expect(chargeExecuteMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('hands the approved gateway charge to the compensation service when the participant claim loses the race', async () => {
    chargeExecuteMock.mockResolvedValue({
      kind: 'SETTLED',
      approved: true,
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          billSplitParticipant: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
        }),
    );

    await expect(service.execute('token', dto)).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(compensateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: 'attempt-1',
        billId: 'bill-1',
        restaurantId: 'restaurant-1',
        currency: 'CLP',
        charge: expect.objectContaining({ providerReference: 'ORD01' }),
      }),
    );
    expect(attemptUpdateMock).not.toHaveBeenCalled();
  });

  it('refuses a participant that already paid or was cancelled with the stable PARTICIPANT_NOT_PAYABLE code', async () => {
    participantFindUniqueMock.mockResolvedValue({
      id: 'participant-1',
      billSplitId: 'split-1',
      status: BillSplitParticipantStatus.PAID,
      allocatedAmount: new Prisma.Decimal(5000),
      paidAmount: new Prisma.Decimal(5000),
      billSplit: {
        bill: {
          id: 'bill-1',
          status: BillStatus.OPEN,
          branch: {
            restaurantId: 'restaurant-1',
            restaurant: { currency: 'CLP' },
          },
        },
      },
    });

    await expect(service.execute('token', dto)).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'PARTICIPANT_NOT_PAYABLE',
        message: 'Este participante ya completó su pago o fue cancelado.',
      },
    });

    expect(chargeExecuteMock).not.toHaveBeenCalled();
    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it('reports PARTICIPANT_NOT_PAYABLE when the participant claim loses the race after the charge', async () => {
    chargeExecuteMock.mockResolvedValue({
      kind: 'SETTLED',
      approved: true,
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD02',
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          billSplitParticipant: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
        }),
    );

    await expect(service.execute('token', dto)).rejects.toMatchObject({
      status: 409,
      response: { code: 'PARTICIPANT_NOT_PAYABLE' },
    });
    expect(compensateMock).toHaveBeenCalled();
  });

  it('fails the offline attempt when the participant claim loses the race', async () => {
    chargeExecuteMock.mockResolvedValue({
      kind: 'SETTLED',
      approved: true,
      providerName: 'MANUAL',
      providerReference: 'manual-ref-1',
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          billSplitParticipant: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
        }),
    );

    await expect(service.execute('token', dto)).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: {
        id: 'attempt-1',
        status: PaymentAttemptStatus.PENDING,
        provider: 'MANUAL',
      },
      data: {
        status: PaymentAttemptStatus.FAILED,
        failureReason: 'Este participante ya completó su pago o fue cancelado.',
      },
    });
  });

  describe('with an Idempotency-Key', () => {
    const KEY = 'split-key-0001';
    const succeededAttempt = (overrides: Record<string, unknown> = {}) => ({
      id: 'attempt-9',
      billId: 'bill-1',
      orderId: null,
      billSplitParticipantId: 'participant-1',
      amount: new Prisma.Decimal(5300),
      tipAmount: new Prisma.Decimal(300),
      status: PaymentAttemptStatus.SUCCEEDED,
      providerReference: 'ORD9',
      payment: {
        id: 'payment-9',
        billId: 'bill-1',
        amount: new Prisma.Decimal(5300),
        currency: 'CLP',
        provider: 'MERCADO_PAGO',
        providerReference: 'ORD9',
        status: 'PAID',
        paidAt: new Date('2026-12-05T12:00:00.000Z'),
      },
      ...overrides,
    });
    const paidParticipant = () => ({
      id: 'participant-1',
      billSplitId: 'split-1',
      status: BillSplitParticipantStatus.PAID,
      allocatedAmount: new Prisma.Decimal(5000),
      paidAmount: new Prisma.Decimal(5000),
      billSplit: {
        bill: {
          id: 'bill-1',
          status: BillStatus.PAID,
          subtotalAmount: new Prisma.Decimal(5000),
          discountAmount: new Prisma.Decimal(0),
          tipAmount: new Prisma.Decimal(300),
          totalAmount: new Prisma.Decimal(5300),
          remainingAmount: new Prisma.Decimal(0),
          branch: {
            restaurantId: 'restaurant-1',
            restaurant: { currency: 'CLP' },
          },
        },
      },
    });

    it('returns the original payment for a PAID participant without charging', async () => {
      participantFindUniqueMock.mockResolvedValue(paidParticipant());
      attemptFindFirstMock.mockResolvedValue(succeededAttempt());

      const result = await service.execute('token', dto, KEY);

      expect(result).toMatchObject({
        paymentId: 'payment-9',
        providerReference: 'ORD9',
        bill: {
          billId: 'bill-1',
          status: BillStatus.PAID,
          remainingAmount: '0',
        },
        order: null,
      });
      expect(attemptFindFirstMock.mock.calls[0][0]).toMatchObject({
        where: { idempotencyKey: KEY, billId: 'bill-1' },
      });
      expect(chargeExecuteMock).not.toHaveBeenCalled();
      expect(reservePaymentAttempt).not.toHaveBeenCalled();
    });

    it('rejects the key with another tip as PAYMENT_IDEMPOTENCY_KEY_REUSED', async () => {
      participantFindUniqueMock.mockResolvedValue(paidParticipant());
      attemptFindFirstMock.mockResolvedValue(succeededAttempt());

      await expect(
        service.execute('token', { ...(dto as object), tipAmount: '900' }, KEY),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' },
      });
      expect(chargeExecuteMock).not.toHaveBeenCalled();
    });

    it('rejects the key of another participant of the same bill', async () => {
      attemptFindFirstMock.mockResolvedValue(
        succeededAttempt({ billSplitParticipantId: 'participant-2' }),
      );

      await expect(service.execute('token', dto, KEY)).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' },
      });
      expect(reservePaymentAttempt).not.toHaveBeenCalled();
    });

    it('passes the key to the attempt reservation when there is no previous attempt', async () => {
      chargeExecuteMock.mockResolvedValue({
        kind: 'PENDING',
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      });

      await expect(service.execute('token', dto, KEY)).rejects.toMatchObject({
        response: { code: 'PAYMENT_IN_REVIEW' },
      });

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({ idempotencyKey: KEY }),
      });
    });

    it('does not look up attempts by key without the header', async () => {
      chargeExecuteMock.mockResolvedValue({
        kind: 'PENDING',
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      });

      await expect(service.execute('token', dto)).rejects.toMatchObject({
        response: { code: 'PAYMENT_IN_REVIEW' },
      });

      for (const call of attemptFindFirstMock.mock.calls as Array<
        [{ where: Record<string, unknown> }]
      >) {
        expect(call[0].where).not.toHaveProperty('idempotencyKey');
      }
    });
  });
});
