import { HttpException } from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
  TerminalChargeStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill, lockBill } from '../../billing/application/lock-bill';
import { assertNoRejectedAttemptBurst } from './assert-no-rejected-attempt-burst';
import { type PaymentGuards, readPaymentGuards } from './read-payment-guards';
import { reservePaymentAttempt } from './reserve-payment-attempt';

jest.mock('./assert-no-rejected-attempt-burst', () => ({
  assertNoRejectedAttemptBurst: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (tx: { bill: { findUnique: (args: unknown) => unknown } }, id: string) =>
      tx.bill.findUnique({ where: { id } }),
  ),
}));
jest.mock('./read-payment-guards', () => ({
  ...jest.requireActual<object>('./read-payment-guards'),
  readPaymentGuards: jest.fn(),
}));

const d = (value: number) => new Prisma.Decimal(value);

const CLEAR_GUARDS: PaymentGuards = {
  activeChargeStatus: null,
  paymentInReview: false,
  idempotentPaymentExists: false,
  participant: null,
  inFlightAttempt: false,
};

describe('reservePaymentAttempt', () => {
  const billFindUniqueMock = jest.fn();
  const attemptCreateMock = jest.fn();
  const tx = {
    bill: { findUnique: billFindUniqueMock },
    paymentAttempt: { create: attemptCreateMock },
  };
  const transactionMock = jest.fn((callback: (client: unknown) => unknown) =>
    callback(tx),
  );
  const prisma = { $transaction: transactionMock } as unknown as PrismaService;

  const base = {
    billId: 'bill-1',
    amount: d(5000),
    tipAmount: d(0),
    provider: 'MANUAL',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    billFindUniqueMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: d(9000),
    });
    jest.mocked(readPaymentGuards).mockResolvedValue({ ...CLEAR_GUARDS });
    jest.mocked(assertNoRejectedAttemptBurst).mockResolvedValue(undefined);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
  });

  describe('rejected attempts brake', () => {
    it('checks the brake for the bill before opening the transaction', async () => {
      await reservePaymentAttempt(prisma, base);

      expect(assertNoRejectedAttemptBurst).toHaveBeenCalledWith(
        prisma,
        'bill-1',
      );
      expect(
        jest.mocked(assertNoRejectedAttemptBurst).mock.invocationCallOrder[0],
      ).toBeLessThan(transactionMock.mock.invocationCallOrder[0]);
    });

    it('lets the 429 through untouched and creates nothing when the brake trips', async () => {
      const blocked = new HttpException(
        { statusCode: 429, code: 'PAYMENT_TEMPORARILY_BLOCKED' },
        429,
      );
      jest.mocked(assertNoRejectedAttemptBurst).mockRejectedValueOnce(blocked);

      await expect(reservePaymentAttempt(prisma, base)).rejects.toBe(blocked);

      expect(transactionMock).not.toHaveBeenCalled();
      expect(lockBill).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });
  });

  it('locks the bill and reads every guard before creating the attempt', async () => {
    const attempt = await reservePaymentAttempt(prisma, base);

    expect(attempt).toEqual({ id: 'attempt-1' });
    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(readPaymentGuards).toHaveBeenCalledTimes(1);
    expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(readPaymentGuards).mock.invocationCallOrder[0],
    );
    expect(
      jest.mocked(readPaymentGuards).mock.invocationCallOrder[0],
    ).toBeLessThan(attemptCreateMock.mock.invocationCallOrder[0]);
    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: {
        billId: 'bill-1',
        orderId: null,
        billSplitParticipantId: null,
        amount: d(5000),
        tipAmount: d(0),
        provider: 'MANUAL',
        status: PaymentAttemptStatus.PENDING,
      },
    });
  });

  it('answers 409 BILL_HAS_ACTIVE_CHARGE without creating an attempt', async () => {
    jest.mocked(readPaymentGuards).mockResolvedValue({
      ...CLEAR_GUARDS,
      activeChargeStatus: TerminalChargeStatus.SENT,
    });

    await expect(reservePaymentAttempt(prisma, base)).rejects.toMatchObject({
      status: 409,
      response: { code: 'BILL_HAS_ACTIVE_CHARGE' },
    });

    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  describe('payment in review', () => {
    const inReview = { ...CLEAR_GUARDS, paymentInReview: true };

    it('refuses the attempt when the caller asks for the review check', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue(inReview);

      await expect(
        reservePaymentAttempt(prisma, {
          ...base,
          principalAmount: d(5000),
          checkPaymentInReview: true,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_REVIEW' },
      });

      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('ignores an attempt in review when the caller did not ask for the check', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue(inReview);

      await expect(
        reservePaymentAttempt(prisma, { ...base, orderId: 'order-1' }),
      ).resolves.toEqual({ id: 'attempt-1' });
    });

    it('reports the review before an active terminal charge', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...inReview,
        activeChargeStatus: TerminalChargeStatus.UNKNOWN,
      });

      await expect(
        reservePaymentAttempt(prisma, {
          ...base,
          principalAmount: d(5000),
          checkPaymentInReview: true,
        }),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });
    });
  });

  describe('staff and QR bill payments', () => {
    it('rejects an amount above the remaining balance with 409 PAYMENT_EXCEEDS_REMAINING', async () => {
      await expect(
        reservePaymentAttempt(prisma, { ...base, principalAmount: d(9500) }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PAYMENT_EXCEEDS_REMAINING',
          remainingAmount: '9000',
        },
      });

      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects a bill that is no longer payable', async () => {
      billFindUniqueMock.mockResolvedValue({
        status: BillStatus.PAID,
        remainingAmount: d(0),
      });

      await expect(
        reservePaymentAttempt(prisma, { ...base, principalAmount: d(5000) }),
      ).rejects.toMatchObject({ status: 409 });

      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it.each([BillStatus.ABANDONED, BillStatus.VOID])(
      'rejects a %s bill with BILL_NOT_PAYABLE and the same message as before',
      async (status) => {
        billFindUniqueMock.mockResolvedValue({
          status,
          remainingAmount: d(5000),
        });

        await expect(
          reservePaymentAttempt(prisma, { ...base, principalAmount: d(5000) }),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'BILL_NOT_PAYABLE',
            message: 'La cuenta indicada no admite pagos en su estado actual.',
          },
        });

        expect(attemptCreateMock).not.toHaveBeenCalled();
      },
    );

    it('locks and reads the balance in a single statement, without a separate lock', async () => {
      await reservePaymentAttempt(prisma, {
        ...base,
        principalAmount: d(5000),
      });

      expect(lockAndReadBill).toHaveBeenCalledWith(tx, 'bill-1');
      expect(lockBill).not.toHaveBeenCalled();
      expect(billFindUniqueMock).toHaveBeenCalledTimes(1);
      expect(
        jest.mocked(lockAndReadBill).mock.invocationCallOrder[0],
      ).toBeLessThan(
        jest.mocked(readPaymentGuards).mock.invocationCallOrder[0],
      );
    });

    it('does not ask for a duplicate attempt on a bill payment', async () => {
      await reservePaymentAttempt(prisma, {
        ...base,
        principalAmount: d(5000),
      });

      expect(readPaymentGuards).toHaveBeenCalledWith(tx, 'bill-1', {
        participantId: undefined,
        inFlight: undefined,
      });
    });

    it('does not block a second partial payment on the same bill', async () => {
      await reservePaymentAttempt(prisma, {
        ...base,
        principalAmount: d(5000),
      });
      await reservePaymentAttempt(prisma, {
        ...base,
        principalAmount: d(4000),
      });

      expect(attemptCreateMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('QR order payments', () => {
    const orderInput = { ...base, orderId: 'order-1' };

    it('only locks the bill and never reads its balance for an order payment', async () => {
      await reservePaymentAttempt(prisma, orderInput);

      expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
      expect(lockAndReadBill).not.toHaveBeenCalled();
      expect(billFindUniqueMock).not.toHaveBeenCalled();
    });

    it('rejects a double tap while a recent attempt without provider reference exists', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        inFlightAttempt: true,
      });

      await expect(
        reservePaymentAttempt(prisma, orderInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });

      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('looks for the order attempt inside the duplicate window', async () => {
      const before = Date.now();

      await reservePaymentAttempt(prisma, orderInput);

      const options = jest.mocked(readPaymentGuards).mock.calls[0][2];
      expect(options?.inFlight).toMatchObject({ orderId: 'order-1' });
      expect(options?.inFlight?.participantId).toBeUndefined();
      expect(options?.inFlight?.since.getTime()).toBeGreaterThanOrEqual(
        before - 30 * 1000,
      );
      expect(options?.inFlight?.since.getTime()).toBeLessThanOrEqual(
        Date.now() - 30 * 1000 + 1000,
      );
    });

    it('stores the order on the attempt when nothing is in flight', async () => {
      await reservePaymentAttempt(prisma, orderInput);

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({ orderId: 'order-1' }),
      });
    });
  });

  describe('split participant payments', () => {
    const participantInput = {
      ...base,
      participant: { id: 'participant-1', paidAmount: d(0) },
    };
    const participantRow = {
      status: BillSplitParticipantStatus.PENDING,
      allocatedAmount: d(5000),
      paidAmount: d(0),
    };

    beforeEach(() => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: participantRow,
      });
    });

    it('creates the attempt bound to the participant', async () => {
      await reservePaymentAttempt(prisma, participantInput);

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          billSplitParticipantId: 'participant-1',
        }),
      });
    });

    it('reads the participant and the duplicate attempt in the same guards statement', async () => {
      await reservePaymentAttempt(prisma, participantInput);

      expect(readPaymentGuards).toHaveBeenCalledTimes(1);
      expect(readPaymentGuards).toHaveBeenCalledWith(tx, 'bill-1', {
        participantId: 'participant-1',
        inFlight: {
          orderId: undefined,
          participantId: 'participant-1',
          since: expect.any(Date),
        },
      });
    });

    it('rejects a stale share larger than what the bill still owes', async () => {
      billFindUniqueMock.mockResolvedValue({
        status: BillStatus.PARTIALLY_PAID,
        remainingAmount: d(3000),
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SPLIT_OUT_OF_SYNC', remainingAmount: '3000' },
      });

      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects a participant that was cancelled or already paid', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: {
          ...participantRow,
          status: BillSplitParticipantStatus.CANCELLED,
        },
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PARTICIPANT_NOT_PAYABLE' },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects a participant that does not exist anymore', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({ ...CLEAR_GUARDS });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PARTICIPANT_NOT_PAYABLE' },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects when the participant paid something since the link was loaded', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: { ...participantRow, paidAmount: d(2000) },
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PARTICIPANT_NOT_PAYABLE' },
      });
    });

    it('rejects a second tap on the same participant link', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: participantRow,
        inFlightAttempt: true,
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_PROGRESS' } });
    });

    it('checks the participant before reporting a duplicate tap', async () => {
      jest.mocked(readPaymentGuards).mockResolvedValue({
        ...CLEAR_GUARDS,
        participant: {
          ...participantRow,
          status: BillSplitParticipantStatus.PAID,
        },
        inFlightAttempt: true,
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({
        response: expect.not.objectContaining({ code: 'PAYMENT_IN_PROGRESS' }),
      });
    });
  });

  describe('idempotency key', () => {
    const KEY = 'diner-key-0001';
    const uniqueViolation = () =>
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      });

    it('persists the key on the attempt only when it is given', async () => {
      await reservePaymentAttempt(prisma, { ...base, idempotencyKey: KEY });
      await reservePaymentAttempt(prisma, base);

      expect(attemptCreateMock.mock.calls[0][0].data).toMatchObject({
        idempotencyKey: KEY,
      });
      expect(attemptCreateMock.mock.calls[1][0].data).not.toHaveProperty(
        'idempotencyKey',
      );
    });

    it('translates a unique violation with a key into 409 PAYMENT_IN_PROGRESS', async () => {
      attemptCreateMock.mockRejectedValueOnce(uniqueViolation());

      await expect(
        reservePaymentAttempt(prisma, { ...base, idempotencyKey: KEY }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });
    });

    it('keeps the lock order: bill lock first, then the guards, then the insert', async () => {
      await reservePaymentAttempt(prisma, { ...base, idempotencyKey: KEY });

      expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
        attemptCreateMock.mock.invocationCallOrder[0],
      );
    });

    it('does not translate a unique violation when there is no key', async () => {
      const error = uniqueViolation();
      attemptCreateMock.mockRejectedValueOnce(error);

      await expect(reservePaymentAttempt(prisma, base)).rejects.toBe(error);
    });

    it('turns the losing request of two concurrent calls with the same key into a conflict and never a 500', async () => {
      attemptCreateMock
        .mockResolvedValueOnce({ id: 'attempt-1' })
        .mockRejectedValueOnce(uniqueViolation());

      const results = await Promise.allSettled([
        reservePaymentAttempt(prisma, { ...base, idempotencyKey: KEY }),
        reservePaymentAttempt(prisma, { ...base, idempotencyKey: KEY }),
      ]);

      expect(results[0].status).toBe('fulfilled');
      expect(results[1]).toMatchObject({
        status: 'rejected',
        reason: { status: 409, response: { code: 'PAYMENT_IN_PROGRESS' } },
      });
    });
  });
});
