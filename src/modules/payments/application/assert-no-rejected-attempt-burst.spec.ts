import type { HttpException } from '@nestjs/common';
import { PaymentAttemptStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  AUTO_REFUND_FAILURE_REASON,
  MANUAL_RECONCILIATION_FAILURE_REASON,
} from './approved-charge-compensation.service';
import {
  assertNoRejectedAttemptBurst,
  PAYMENT_TEMPORARILY_BLOCKED_CODE,
  REJECTED_ATTEMPTS_LIMIT,
  REJECTED_ATTEMPTS_WINDOW_MS,
} from './assert-no-rejected-attempt-burst';
import { IDEMPOTENT_REPLAY_FAILURE_REASON } from './idempotent-payment';
import {
  ABORTED_FAILURE_REASON,
  NETWORK_ERROR_FAILURE_REASON,
  TIMEOUT_FAILURE_REASON,
  UNRECONCILED_APPROVAL_FAILURE_REASON,
} from '../domain/redirect-failure-reasons';

describe('assertNoRejectedAttemptBurst', () => {
  const now = new Date('2026-12-10T15:00:00.000Z');
  const findManyMock = jest.fn();
  const prisma = {
    paymentAttempt: { findMany: findManyMock },
  } as unknown as PrismaService;

  const rows = (count: number, minutesAgo = 1) =>
    Array.from({ length: count }, (_, index) => ({
      updatedAt: new Date(now.getTime() - (minutesAgo + index) * 60_000),
    }));

  const capture = async (): Promise<HttpException> => {
    try {
      await assertNoRejectedAttemptBurst(prisma, 'bill-1', now);
    } catch (error) {
      return error as HttpException;
    }

    throw new Error('el freno no se activo');
  };

  beforeEach(() => {
    jest.clearAllMocks();
    findManyMock.mockResolvedValue([]);
  });

  it('allows the payment when the bill has no recent rejected attempts', async () => {
    await expect(
      assertNoRejectedAttemptBurst(prisma, 'bill-1', now),
    ).resolves.toBeUndefined();
  });

  it('allows the payment while the rejected attempts stay below the limit', async () => {
    findManyMock.mockResolvedValue(rows(REJECTED_ATTEMPTS_LIMIT - 1));

    await expect(
      assertNoRejectedAttemptBurst(prisma, 'bill-1', now),
    ).resolves.toBeUndefined();
  });

  it('counts only FAILED attempts of that bill inside the window and takes no more than the limit', async () => {
    await assertNoRejectedAttemptBurst(prisma, 'bill-1', now);

    expect(findManyMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        billId: 'bill-1',
        status: PaymentAttemptStatus.FAILED,
        updatedAt: {
          gte: new Date(now.getTime() - REJECTED_ATTEMPTS_WINDOW_MS),
        },
      }) as unknown,
      select: { updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: REJECTED_ATTEMPTS_LIMIT,
    });
  });

  it('does not count failures that are not a rejection of the diner payment', async () => {
    await assertNoRejectedAttemptBurst(prisma, 'bill-1', now);

    const { where } = findManyMock.mock.calls[0][0] as {
      where: { OR: [unknown, { failureReason: { notIn: string[] } }] };
    };
    const excluded = where.OR[1].failureReason.notIn;

    expect(where.OR[0]).toEqual({ failureReason: null });
    expect(excluded).toEqual(
      expect.arrayContaining([
        ABORTED_FAILURE_REASON,
        TIMEOUT_FAILURE_REASON,
        NETWORK_ERROR_FAILURE_REASON,
        UNRECONCILED_APPROVAL_FAILURE_REASON,
        AUTO_REFUND_FAILURE_REASON,
        MANUAL_RECONCILIATION_FAILURE_REASON,
        IDEMPOTENT_REPLAY_FAILURE_REASON,
      ]),
    );
  });

  it('answers 429 PAYMENT_TEMPORARILY_BLOCKED with a Spanish message at the limit', async () => {
    findManyMock.mockResolvedValue(rows(REJECTED_ATTEMPTS_LIMIT));

    const error = await capture();

    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({
      statusCode: 429,
      code: PAYMENT_TEMPORARILY_BLOCKED_CODE,
      message: expect.stringContaining('pagos rechazados') as unknown,
    });
  });

  it('tells how long to wait: until the oldest counted rejection leaves the window', async () => {
    findManyMock.mockResolvedValue([
      { updatedAt: new Date(now.getTime() - 1 * 60_000) },
      { updatedAt: new Date(now.getTime() - 2 * 60_000) },
      { updatedAt: new Date(now.getTime() - 3 * 60_000) },
      { updatedAt: new Date(now.getTime() - 4 * 60_000) },
      { updatedAt: new Date(now.getTime() - 6 * 60_000) },
    ]);

    const error = await capture();

    expect(error.getResponse()).toMatchObject({ retryAfterSeconds: 4 * 60 });
  });

  it('never tells to wait less than one second', async () => {
    findManyMock.mockResolvedValue(
      rows(REJECTED_ATTEMPTS_LIMIT, REJECTED_ATTEMPTS_WINDOW_MS / 60_000),
    );

    const error = await capture();

    expect(error.getResponse()).toMatchObject({ retryAfterSeconds: 1 });
  });
});
