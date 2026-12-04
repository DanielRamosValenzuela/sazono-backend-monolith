import {
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill, lockBill } from '../../billing/application/lock-bill';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import { reservePaymentAttempt } from './reserve-payment-attempt';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (tx: { bill: { findUnique: (args: unknown) => unknown } }, id: string) =>
      tx.bill.findUnique({ where: { id } }),
  ),
}));
jest.mock('./assert-no-active-terminal-charge', () => ({
  assertNoActiveTerminalCharge: jest.fn().mockResolvedValue(undefined),
}));

const d = (value: number) => new Prisma.Decimal(value);

describe('reservePaymentAttempt', () => {
  const billFindUniqueMock = jest.fn();
  const participantFindUniqueMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const attemptCreateMock = jest.fn();
  const tx = {
    bill: { findUnique: billFindUniqueMock },
    billSplitParticipant: { findUnique: participantFindUniqueMock },
    paymentAttempt: {
      findFirst: attemptFindFirstMock,
      create: attemptCreateMock,
    },
  };
  const prisma = {
    $transaction: jest.fn((callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;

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
    attemptFindFirstMock.mockResolvedValue(null);
    attemptCreateMock.mockResolvedValue({ id: 'attempt-1' });
  });

  it('locks the bill and checks the terminal before creating the attempt', async () => {
    const attempt = await reservePaymentAttempt(prisma, base);

    expect(attempt).toEqual({ id: 'attempt-1' });
    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(assertNoActiveTerminalCharge).toHaveBeenCalledWith(tx, 'bill-1');
    expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
      attemptCreateMock.mock.invocationCallOrder[0],
    );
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

  it('propagates BILL_HAS_ACTIVE_CHARGE without creating an attempt', async () => {
    jest
      .mocked(assertNoActiveTerminalCharge)
      .mockRejectedValueOnce(
        Object.assign(new Error('active'), { code: 'BILL_HAS_ACTIVE_CHARGE' }),
      );

    await expect(reservePaymentAttempt(prisma, base)).rejects.toMatchObject({
      code: 'BILL_HAS_ACTIVE_CHARGE',
    });

    expect(attemptCreateMock).not.toHaveBeenCalled();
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
        jest.mocked(assertNoActiveTerminalCharge).mock.invocationCallOrder[0],
      );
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
      expect(attemptFindFirstMock).not.toHaveBeenCalled();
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
      attemptFindFirstMock.mockResolvedValue({ id: 'attempt-0' });

      await expect(
        reservePaymentAttempt(prisma, orderInput),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PAYMENT_IN_PROGRESS' },
      });

      const where = (
        attemptFindFirstMock.mock.calls[0] as [
          { where: Record<string, unknown> },
        ]
      )[0].where;
      expect(where).toMatchObject({
        orderId: 'order-1',
        status: PaymentAttemptStatus.PENDING,
        providerReference: null,
      });
      expect(where.createdAt).toEqual({ gte: expect.any(Date) });
      expect(attemptCreateMock).not.toHaveBeenCalled();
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
      participantFindUniqueMock.mockResolvedValue(participantRow);
    });

    it('creates the attempt bound to the participant', async () => {
      await reservePaymentAttempt(prisma, participantInput);

      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          billSplitParticipantId: 'participant-1',
        }),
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
      participantFindUniqueMock.mockResolvedValue({
        ...participantRow,
        status: BillSplitParticipantStatus.CANCELLED,
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({ status: 409 });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it('rejects when the participant paid something since the link was loaded', async () => {
      participantFindUniqueMock.mockResolvedValue({
        ...participantRow,
        paidAmount: d(2000),
      });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('rejects a second tap on the same participant link', async () => {
      attemptFindFirstMock.mockResolvedValue({ id: 'attempt-0' });

      await expect(
        reservePaymentAttempt(prisma, participantInput),
      ).rejects.toMatchObject({ response: { code: 'PAYMENT_IN_PROGRESS' } });
      expect(attemptFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            billSplitParticipantId: 'participant-1',
          }),
        }),
      );
    });
  });
});
