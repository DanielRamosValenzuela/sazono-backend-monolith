import { ConflictException, type Logger } from '@nestjs/common';
import { PaymentAttemptStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { ApprovedChargeCompensationService } from './approved-charge-compensation.service';
import {
  mapPaymentTransactionError,
  releaseFailedAttempt,
} from './release-failed-attempt';

describe('releaseFailedAttempt', () => {
  const updateManyMock = jest.fn();
  const prisma = {
    paymentAttempt: { updateMany: updateManyMock },
  } as unknown as PrismaService;
  const errorMock = jest.fn();
  const logger = { error: errorMock } as unknown as Logger;
  const checkout = { cardToken: 't', paymentMethodId: 'visa', installments: 1 };
  const base = {
    attemptId: 'attempt-1',
    offlineProvider: 'MANUAL',
    checkout: undefined,
    charge: undefined,
    error: new Error('deadlock detected'),
    logger,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    updateManyMock.mockResolvedValue({ count: 1 });
  });

  it('marks the attempt FAILED when nothing was charged and no checkout was sent', async () => {
    await releaseFailedAttempt(prisma, base);

    expect(updateManyMock).toHaveBeenCalledWith({
      where: {
        id: 'attempt-1',
        status: PaymentAttemptStatus.PENDING,
        provider: 'MANUAL',
      },
      data: {
        status: PaymentAttemptStatus.FAILED,
        failureReason: 'deadlock detected',
      },
    });
  });

  it('marks the attempt FAILED when the offline recorder approved before the booking failed', async () => {
    await releaseFailedAttempt(prisma, {
      ...base,
      charge: {
        kind: 'SETTLED',
        approved: true,
        providerName: 'MANUAL',
        providerReference: 'manual-ref',
      },
    });

    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the attempt PENDING and logs when a gateway approved the charge', async () => {
    await releaseFailedAttempt(prisma, {
      ...base,
      checkout,
      charge: {
        kind: 'SETTLED',
        approved: true,
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      },
    });

    expect(updateManyMock).not.toHaveBeenCalled();
    expect(errorMock).toHaveBeenCalledWith(
      expect.stringContaining('attempt-1'),
      expect.any(String),
    );
  });

  it('hands an approved gateway charge to the compensation service instead of only logging', async () => {
    const executeMock = jest.fn().mockResolvedValue(undefined);
    const charge = {
      kind: 'SETTLED' as const,
      approved: true,
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
    };

    await releaseFailedAttempt(prisma, {
      ...base,
      checkout,
      charge,
      compensation: {
        service: {
          execute: executeMock,
        } as unknown as ApprovedChargeCompensationService,
        billId: 'bill-1',
        restaurantId: 'restaurant-1',
        amount: new Prisma.Decimal(5000),
        currency: 'CLP',
      },
    });

    expect(executeMock).toHaveBeenCalledWith({
      attemptId: 'attempt-1',
      billId: 'bill-1',
      restaurantId: 'restaurant-1',
      amount: new Prisma.Decimal(5000),
      currency: 'CLP',
      charge,
      error: base.error,
    });
    expect(updateManyMock).not.toHaveBeenCalled();
    expect(errorMock).not.toHaveBeenCalled();
  });

  it('keeps the attempt PENDING and logs when the gateway call itself threw after a checkout was sent', async () => {
    await releaseFailedAttempt(prisma, { ...base, checkout });

    expect(updateManyMock).not.toHaveBeenCalled();
    expect(errorMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a pending gateway charge for the reconciler', async () => {
    await releaseFailedAttempt(prisma, {
      ...base,
      checkout,
      charge: {
        kind: 'PENDING',
        providerName: 'MERCADO_PAGO',
        providerReference: 'ORD01',
      },
    });

    expect(updateManyMock).not.toHaveBeenCalled();
    expect(errorMock).not.toHaveBeenCalled();
  });

  it('swallows a cleanup failure so the original error is the one surfaced', async () => {
    updateManyMock.mockRejectedValue(new Error('pool timeout'));

    await expect(releaseFailedAttempt(prisma, base)).resolves.toBeUndefined();

    expect(errorMock).toHaveBeenCalledTimes(1);
  });

  it('truncates a very long failure reason', async () => {
    await releaseFailedAttempt(prisma, {
      ...base,
      error: new Error('x'.repeat(1000)),
    });

    const call = updateManyMock.mock.calls[0] as [
      { data: { failureReason: string } },
    ];
    expect(call[0].data.failureReason).toHaveLength(250);
  });
});

describe('mapPaymentTransactionError', () => {
  it.each(['P2028', 'P2034'])(
    'turns Prisma %s into a retryable 409 PAYMENT_BUSY',
    (code) => {
      const mapped = mapPaymentTransactionError(
        new Prisma.PrismaClientKnownRequestError('busy', {
          code,
          clientVersion: 'test',
        }),
      );

      expect(mapped).toBeInstanceOf(ConflictException);
      expect((mapped as ConflictException).getResponse()).toMatchObject({
        code: 'PAYMENT_BUSY',
      });
    },
  );

  it('returns every other error untouched', () => {
    const error = new Error('boom');

    expect(mapPaymentTransactionError(error)).toBe(error);
  });
});
