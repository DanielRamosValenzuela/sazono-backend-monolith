import { ConflictException, Logger } from '@nestjs/common';
import { PaymentAttemptStatus, Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { PushNotificationService } from '../../notifications/application/push-notification.service';
import {
  ApprovedChargeCompensationService,
  AUTO_REFUND_FAILURE_REASON,
  MANUAL_RECONCILIATION_FAILURE_REASON,
  type CompensateApprovedChargeInput,
} from './approved-charge-compensation.service';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';
import type { GatewayRefundOutcome } from './ports/payment-gateway.port';

describe('ApprovedChargeCompensationService', () => {
  const attemptUpdateManyMock = jest.fn();
  const attemptFindUniqueMock = jest.fn();
  const billFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();
  const auditRecordMock = jest.fn();
  const failExecuteMock = jest.fn();
  const resolveAvailableMock = jest.fn();
  const refundMock = jest.fn();
  const notifyBranchRolesMock = jest.fn();
  const errorSpy = jest.spyOn(Logger.prototype, 'error');
  const warnSpy = jest.spyOn(Logger.prototype, 'warn');

  const tx = {
    paymentAttempt: { updateMany: attemptUpdateManyMock },
    bill: { findUnique: billFindUniqueMock },
  };
  const prisma = {
    paymentAttempt: {
      updateMany: attemptUpdateManyMock,
      findUnique: attemptFindUniqueMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const resolver: PaymentGatewayResolverPort = {
    resolveAvailable: resolveAvailableMock,
    hasConnectedAccount: jest.fn(),
  };

  const service = new ApprovedChargeCompensationService(
    prisma,
    { record: auditRecordMock } as unknown as AuditService,
    { execute: failExecuteMock },
    resolver,
    {
      notifyBranchRoles: notifyBranchRolesMock,
    } as unknown as PushNotificationService,
  );

  const input: CompensateApprovedChargeInput = {
    attemptId: 'attempt-1',
    billId: 'bill-1',
    restaurantId: 'restaurant-1',
    amount: new Prisma.Decimal(11800),
    currency: 'CLP',
    charge: {
      kind: 'SETTLED',
      approved: true,
      providerName: 'MERCADO_PAGO',
      providerReference: 'ORD01',
      gatewayMeta: { transactionId: 'PAY01' },
    },
    error: new ConflictException('La orden ya fue pagada o cancelada.'),
  };

  const withRefund = (outcome: GatewayRefundOutcome | Error) => {
    refundMock.mockImplementation(() =>
      outcome instanceof Error
        ? Promise.reject(outcome)
        : Promise.resolve(outcome),
    );
    resolveAvailableMock.mockResolvedValue([
      {
        provider: 'MERCADO_PAGO',
        gateway: { providerName: 'MERCADO_PAGO', refund: refundMock },
        credentials: { accessToken: 'token' },
      },
    ]);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    errorSpy.mockImplementation();
    warnSpy.mockImplementation();
    attemptUpdateManyMock.mockResolvedValue({ count: 1 });
    attemptFindUniqueMock.mockResolvedValue({
      status: PaymentAttemptStatus.PENDING,
      payment: null,
    });
    billFindUniqueMock.mockResolvedValue({ branchId: 'branch-1' });
    failExecuteMock.mockResolvedValue(undefined);
    auditRecordMock.mockResolvedValue(undefined);
    notifyBranchRolesMock.mockResolvedValue(undefined);
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
  });

  afterAll(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('persists the gateway reference, refunds the charge once and fails the attempt when the booking can never succeed', async () => {
    withRefund({ kind: 'REFUNDED', providerRefundReference: 'REF01' });

    await service.execute(input);

    expect(attemptUpdateManyMock).toHaveBeenNthCalledWith(1, {
      where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
      data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
    });
    expect(refundMock).toHaveBeenCalledTimes(1);
    expect(refundMock).toHaveBeenCalledWith({
      restaurantId: 'restaurant-1',
      refundId: 'attempt-1',
      idempotencyKey: 'auto-attempt-1',
      providerReference: 'ORD01',
      amount: new Prisma.Decimal(11800),
      paymentAmount: new Prisma.Decimal(11800),
      alreadyRefundedAmount: new Prisma.Decimal(0),
      currency: 'CLP',
      credentials: { accessToken: 'token' },
      gatewayMeta: { transactionId: 'PAY01' },
    });
    expect(failExecuteMock).toHaveBeenCalledWith(tx, {
      attemptId: 'attempt-1',
      providerReference: 'ORD01',
      failureReason: AUTO_REFUND_FAILURE_REASON,
    });
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        action: 'PAYMENT_CHARGE_AUTO_REFUNDED',
        entityType: 'PaymentAttempt',
        entityId: 'attempt-1',
        after: expect.objectContaining({
          providerRefundReference: 'REF01',
          amount: '11800',
        }),
      }),
    );
  });

  it.each<[string, GatewayRefundOutcome | Error]>([
    ['PENDING', { kind: 'PENDING', providerRefundReference: 'REF01' }],
    [
      'REJECTED',
      { kind: 'REJECTED', retryable: false, failureReason: 'Sin fondos' },
    ],
    ['AMBIGUOUS', { kind: 'AMBIGUOUS' }],
    ['AMBIGUOUS', new Error('socket hang up')],
  ])(
    'flags the attempt for manual reconciliation when the refund is %s',
    async (kind, outcome) => {
      withRefund(outcome);

      await service.execute(input);

      expect(failExecuteMock).not.toHaveBeenCalled();
      expect(attemptUpdateManyMock).toHaveBeenLastCalledWith({
        where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
        data: { failureReason: MANUAL_RECONCILIATION_FAILURE_REASON },
      });
      expect(auditRecordMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'PAYMENT_CHARGE_ORPHANED',
          entityId: 'attempt-1',
          after: expect.objectContaining({ refundOutcome: kind }),
        }),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('attempt-1'),
      );
    },
  );

  it('flags the attempt when the gateway account is no longer available', async () => {
    resolveAvailableMock.mockResolvedValue([]);

    await service.execute(input);

    expect(refundMock).not.toHaveBeenCalled();
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'PAYMENT_CHARGE_ORPHANED',
        after: expect.objectContaining({ refundOutcome: 'NOT_ATTEMPTED' }),
      }),
    );
  });

  it('flags the attempt when the approved charge has no gateway reference', async () => {
    withRefund({ kind: 'REFUNDED' });

    await service.execute({
      ...input,
      charge: { ...input.charge, providerReference: undefined },
    });

    expect(refundMock).not.toHaveBeenCalled();
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'PAYMENT_CHARGE_ORPHANED' }),
    );
  });

  it.each([
    ['a generic error', new Error('connection reset')],
    [
      'a transaction timeout',
      new Prisma.PrismaClientKnownRequestError('timeout', {
        code: 'P2028',
        clientVersion: 'test',
      }),
    ],
  ])(
    'keeps the attempt PENDING with its reference and does not refund on %s',
    async (_label, error) => {
      withRefund({ kind: 'REFUNDED' });

      await service.execute({ ...input, error });

      expect(attemptUpdateManyMock).toHaveBeenCalledTimes(1);
      expect(attemptUpdateManyMock).toHaveBeenCalledWith({
        where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
        data: { provider: 'MERCADO_PAGO', providerReference: 'ORD01' },
      });
      expect(refundMock).not.toHaveBeenCalled();
      expect(failExecuteMock).not.toHaveBeenCalled();
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('attempt-1'),
      );
    },
  );

  it('does not refund when another path already booked the payment', async () => {
    attemptFindUniqueMock.mockResolvedValue({
      status: PaymentAttemptStatus.SUCCEEDED,
      payment: { id: 'payment-1' },
    });
    withRefund({ kind: 'REFUNDED' });

    await service.execute(input);

    expect(refundMock).not.toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('logs for manual review when the attempt is already resolved without a payment', async () => {
    attemptFindUniqueMock.mockResolvedValue({
      status: PaymentAttemptStatus.FAILED,
      payment: null,
    });
    withRefund({ kind: 'REFUNDED' });

    await service.execute(input);

    expect(refundMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('attempt-1'));
  });

  it('never throws: a failure while compensating is only logged', async () => {
    attemptUpdateManyMock.mockRejectedValue(new Error('pool timeout'));

    await expect(service.execute(input)).resolves.toBe('UNCHANGED');

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('attempt-1'),
      expect.any(String),
    );
  });

  describe('what the caller learns', () => {
    it('answers REFUNDED when the gateway returned the money', async () => {
      withRefund({ kind: 'REFUNDED' });

      await expect(service.execute(input)).resolves.toBe('REFUNDED');
      expect(notifyBranchRolesMock).not.toHaveBeenCalled();
    });

    it('answers MANUAL_RECONCILIATION when the refund could not be done', async () => {
      withRefund({
        kind: 'REJECTED',
        retryable: false,
        failureReason: 'Fuera de plazo',
      });

      await expect(service.execute(input)).resolves.toBe(
        'MANUAL_RECONCILIATION',
      );
    });

    it('answers UNCHANGED on a transient error so the reconciler retries', async () => {
      await expect(
        service.execute({ ...input, error: new Error('connection reset') }),
      ).resolves.toBe('UNCHANGED');
    });

    it('answers UNCHANGED when another path already booked the payment', async () => {
      attemptFindUniqueMock.mockResolvedValue({
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
        payment: { id: 'payment-1' },
      });

      await expect(service.execute(input)).resolves.toBe('UNCHANGED');
    });
  });

  describe('staff alert on manual reconciliation', () => {
    it('warns the branch admins and supervisors after flagging the attempt', async () => {
      withRefund({ kind: 'AMBIGUOUS' });

      await service.execute(input);

      expect(notifyBranchRolesMock).toHaveBeenCalledTimes(1);
      const [branchId, roles, payload] = notifyBranchRolesMock.mock
        .calls[0] as [
        string,
        string[],
        (locale: 'es' | 'en') => {
          title: string;
          data: Record<string, string>;
        },
      ];

      expect(branchId).toBe('branch-1');
      expect(roles).toEqual(['ADMIN', 'SUPERVISOR']);
      expect(payload('es')).toEqual(
        expect.objectContaining({
          title: 'Cobro por conciliar',
          data: {
            type: 'PAYMENT_CHARGE_ORPHANED',
            attemptId: 'attempt-1',
            billId: 'bill-1',
          },
        }),
      );
    });

    it('warns the staff when the gateway account is gone and no refund was tried', async () => {
      resolveAvailableMock.mockResolvedValue([]);

      await service.execute(input);

      expect(notifyBranchRolesMock).toHaveBeenCalledTimes(1);
    });

    it('still reports MANUAL_RECONCILIATION when the push fails', async () => {
      withRefund({ kind: 'AMBIGUOUS' });
      notifyBranchRolesMock.mockRejectedValue(new Error('fcm caido'));

      await expect(service.execute(input)).resolves.toBe(
        'MANUAL_RECONCILIATION',
      );

      expect(auditRecordMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: 'PAYMENT_CHARGE_ORPHANED' }),
      );
    });

    it('does not warn nor audit again for an attempt already flagged for manual reconciliation', async () => {
      attemptFindUniqueMock.mockResolvedValue({
        status: PaymentAttemptStatus.PENDING,
        failureReason: MANUAL_RECONCILIATION_FAILURE_REASON,
        payment: null,
      });
      withRefund({ kind: 'REFUNDED' });

      await expect(service.execute(input)).resolves.toBe(
        'MANUAL_RECONCILIATION',
      );

      expect(refundMock).not.toHaveBeenCalled();
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(notifyBranchRolesMock).not.toHaveBeenCalled();
    });
  });
});
