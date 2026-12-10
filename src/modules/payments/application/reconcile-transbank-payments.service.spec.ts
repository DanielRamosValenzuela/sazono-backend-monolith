import { ConflictException, Logger } from '@nestjs/common';
import { PaymentAttemptStatus } from '@prisma/client';
import type { PaymentAttempt } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { UNRECONCILED_APPROVAL_FAILURE_REASON } from '../domain/redirect-failure-reasons';
import { MANUAL_RECONCILIATION_FAILURE_REASON } from './approved-charge-compensation.service';
import type { ConfirmRedirectPaymentService } from './confirm-redirect-payment.service';
import { ReconcileTransbankPaymentsService } from './reconcile-transbank-payments.service';

describe('ReconcileTransbankPaymentsService', () => {
  const findManyMock = jest.fn();
  const findUniqueMock = jest.fn();
  const prisma = {
    paymentAttempt: { findMany: findManyMock, findUnique: findUniqueMock },
  } as unknown as PrismaService;

  const reconcilePendingAttemptMock = jest.fn();
  const confirmRedirectPaymentService = {
    reconcilePendingAttempt: reconcilePendingAttemptMock,
  } as unknown as ConfirmRedirectPaymentService;

  let service: ReconcileTransbankPaymentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-07-27T12:30:00.000Z'));
    service = new ReconcileTransbankPaymentsService(
      prisma,
      confirmRedirectPaymentService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const buildAttempt = (id: string): PaymentAttempt =>
    ({
      id,
      provider: 'TRANSBANK',
      providerReference: `token-${id}`,
      status: PaymentAttemptStatus.PENDING,
    }) as unknown as PaymentAttempt;

  it('queries only PENDING Transbank attempts with a providerReference older than the configured threshold', async () => {
    findManyMock.mockResolvedValue([]);

    await service.execute(10);

    expect(findManyMock).toHaveBeenCalledWith({
      where: {
        provider: 'TRANSBANK',
        status: PaymentAttemptStatus.PENDING,
        providerReference: { not: null },
        createdAt: { lte: new Date('2026-07-27T12:20:00.000Z') },
        OR: [
          { failureReason: null },
          { failureReason: { not: MANUAL_RECONCILIATION_FAILURE_REASON } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
  });

  it('tallies an attempt approved late by the gateway', async () => {
    const attempt = buildAttempt('attempt-1');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockResolvedValue({
      kind: 'APPROVED',
      payment: { paymentId: 'payment-1' },
    });

    const summary = await service.execute(10);

    expect(reconcilePendingAttemptMock).toHaveBeenCalledWith(attempt);
    expect(summary).toEqual({
      scanned: 1,
      approved: 1,
      rejected: 0,
      stillPending: 0,
      resolvedConcurrently: 0,
      needsManualReview: 0,
    });
  });

  it('tallies an attempt rejected by the gateway', async () => {
    const attempt = buildAttempt('attempt-2');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockResolvedValue({
      kind: 'REJECTED',
      failureReason: 'El pago fue rechazado por el proveedor.',
    });

    const summary = await service.execute(10);

    expect(summary).toEqual({
      scanned: 1,
      approved: 0,
      rejected: 1,
      stillPending: 0,
      resolvedConcurrently: 0,
      needsManualReview: 0,
    });
  });

  it('tallies an attempt Transbank has no record of as rejected', async () => {
    const attempt = buildAttempt('attempt-3');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockResolvedValue({
      kind: 'REJECTED',
      failureReason:
        'La pasarela de pago no tiene un registro de esta transaccion. El intento se marca como fallido.',
    });

    const summary = await service.execute(10);

    expect(summary.rejected).toBe(1);
  });

  it('tallies an attempt still pending at the gateway without failing it', async () => {
    const attempt = buildAttempt('attempt-4');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockResolvedValue({ kind: 'STILL_PENDING' });

    const summary = await service.execute(10);

    expect(summary.stillPending).toBe(1);
  });

  it('counts a ConflictException as resolved concurrently when the attempt is no longer PENDING', async () => {
    const attempt = buildAttempt('attempt-5');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockRejectedValue(
      new ConflictException('El intento de pago ya fue resuelto.'),
    );
    findUniqueMock.mockResolvedValue({
      status: PaymentAttemptStatus.SUCCEEDED,
    });

    const summary = await service.execute(10);

    expect(summary.resolvedConcurrently).toBe(1);
    expect(summary.stillPending).toBe(0);
  });

  it('does not swallow a ConflictException while the attempt is still PENDING: it logs an error and counts it as pending', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const attempt = buildAttempt('attempt-8');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockRejectedValue(
      new ConflictException('El monto pagado supera el saldo pendiente.'),
    );
    findUniqueMock.mockResolvedValue({ status: PaymentAttemptStatus.PENDING });

    const summary = await service.execute(10);

    expect(summary.resolvedConcurrently).toBe(0);
    expect(summary.stillPending).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('attempt-8'));
    errorSpy.mockRestore();
  });

  it('tallies an approved charge that could be neither booked nor reversed as needing manual review and logs an error', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const attempt = buildAttempt('attempt-9');
    findManyMock.mockResolvedValue([attempt]);
    reconcilePendingAttemptMock.mockResolvedValue({
      kind: 'REJECTED',
      failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
    });

    const summary = await service.execute(10);

    expect(summary.needsManualReview).toBe(1);
    expect(summary.rejected).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('attempt-9'));
    errorSpy.mockRestore();
  });

  it('is idempotent: a second run no longer sees the attempt that was reversed or flagged', async () => {
    const attempt = buildAttempt('attempt-10');
    findManyMock.mockResolvedValueOnce([attempt]).mockResolvedValueOnce([]);
    reconcilePendingAttemptMock.mockResolvedValue({
      kind: 'REJECTED',
      failureReason: 'Cobro devuelto',
    });

    const first = await service.execute(10);
    const second = await service.execute(10);

    expect(first.rejected).toBe(1);
    expect(second.scanned).toBe(0);
    expect(reconcilePendingAttemptMock).toHaveBeenCalledTimes(1);
  });

  it('keeps processing remaining attempts when one of them throws an unexpected error', async () => {
    const failingAttempt = buildAttempt('attempt-6');
    const okAttempt = buildAttempt('attempt-7');
    findManyMock.mockResolvedValue([failingAttempt, okAttempt]);
    reconcilePendingAttemptMock
      .mockRejectedValueOnce(new Error('timeout hablando con Transbank'))
      .mockResolvedValueOnce({ kind: 'APPROVED', payment: {} });

    const summary = await service.execute(10);

    expect(summary.scanned).toBe(2);
    expect(summary.approved).toBe(1);
    expect(reconcilePendingAttemptMock).toHaveBeenCalledTimes(2);
  });

  it('does nothing and returns an empty summary when there are no eligible attempts', async () => {
    findManyMock.mockResolvedValue([]);

    const summary = await service.execute(10);

    expect(summary).toEqual({
      scanned: 0,
      approved: 0,
      rejected: 0,
      stillPending: 0,
      resolvedConcurrently: 0,
      needsManualReview: 0,
    });
    expect(reconcilePendingAttemptMock).not.toHaveBeenCalled();
  });
});
