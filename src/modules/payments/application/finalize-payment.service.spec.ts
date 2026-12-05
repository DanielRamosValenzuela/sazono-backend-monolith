import { PaymentMethod, Prisma } from '@prisma/client';
import { lockBill } from '../../billing/application/lock-bill';
import { FinalizePaymentService } from './finalize-payment.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

function buildTx(options: {
  sessionId?: string;
  require?: boolean;
  cannotOpen?: boolean;
}) {
  return {
    staffUserBranchRole: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.cannotOpen ? null : { id: 'role1' }),
    },
    paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    payment: { create: jest.fn().mockResolvedValue({ id: 'p1' }) },
    $queryRaw: jest.fn().mockResolvedValue([
      {
        branchId: 'b1',
        requireOpenCashSession: !!options.require,
        cashSessionId: options.sessionId ?? null,
      },
    ]),
  };
}

const input = {
  attemptId: 'a1',
  billId: 'bill1',
  amount: new Prisma.Decimal(1000),
  currency: 'CLP',
  provider: 'MANUAL',
  method: PaymentMethod.CASH,
  staffUserId: 's1',
};

describe('FinalizePaymentService cash session link', () => {
  const service = new FinalizePaymentService();

  it('locks the bill before touching the attempt or inserting the payment', async () => {
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, input);

    expect(lockBill).toHaveBeenCalledWith(tx, 'bill1');
    const lockOrder = jest.mocked(lockBill).mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(
      tx.paymentAttempt.updateMany.mock.invocationCallOrder[0],
    );
    expect(lockOrder).toBeLessThan(
      tx.payment.create.mock.invocationCallOrder[0],
    );
  });

  it('skips the lock when the caller already holds it', async () => {
    jest.mocked(lockBill).mockClear();
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, { ...input, billAlreadyLocked: true });

    expect(lockBill).not.toHaveBeenCalled();
    expect(tx.paymentAttempt.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.payment.create).toHaveBeenCalledTimes(1);
  });

  it('skips the attempt transition when the attempt was already recorded as succeeded', async () => {
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, {
      ...input,
      attemptAlreadySucceeded: true,
    });

    expect(tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.create).toHaveBeenCalledTimes(1);
  });

  it('links the payment to its attempt so a keyed retry can find the original payment', async () => {
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, input);

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentAttemptId: 'a1' }),
      }),
    );
  });

  it('does not link the payment when the attempt row is written after the payment', async () => {
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, {
      ...input,
      attemptAlreadySucceeded: true,
    });

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentAttemptId: null }),
      }),
    );
  });

  it('still refuses a payment whose attempt was already resolved by someone else', async () => {
    const tx = buildTx({ sessionId: 'cs1' });
    tx.paymentAttempt.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.execute(tx as never, input)).rejects.toMatchObject({
      status: 409,
    });
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('links the payment to the open session of the collector', async () => {
    const tx = buildTx({ sessionId: 'cs1' });

    await service.execute(tx as never, input);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cashSessionId: 'cs1' }),
      }),
    );
  });

  it('leaves it empty when there is no session and none is required', async () => {
    const tx = buildTx({});

    await service.execute(tx as never, input);

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cashSessionId: null }),
      }),
    );
  });

  it('blocks manual cash without session when the branch requires one', async () => {
    const tx = buildTx({ require: true });

    await expect(service.execute(tx as never, input)).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_REQUIRED' },
    });
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('tells a role that cannot open a caja to use another method', async () => {
    const tx = buildTx({ require: true, cannotOpen: true });

    await expect(service.execute(tx as never, input)).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_ROLE_CANNOT_OPEN' },
    });
    expect(tx.staffUserBranchRole.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffUserId: 's1',
          branchId: 'b1',
          role: { in: ['ADMIN', 'SUPERVISOR', 'CASHIER'] },
        }),
      }),
    );
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('lets a supervisor with an open caja collect cash', async () => {
    const tx = buildTx({ require: true, sessionId: 'cs9' });

    await service.execute(tx as never, input);

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cashSessionId: 'cs9' }),
      }),
    );
  });

  it('does not require a session for card payments or web payments', async () => {
    const card = buildTx({ require: true });
    await service.execute(card as never, {
      ...input,
      method: PaymentMethod.CREDIT_CARD,
    });
    expect(card.payment.create).toHaveBeenCalled();

    const web = buildTx({ require: true });
    await service.execute(web as never, { ...input, staffUserId: undefined });
    expect(web.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('FinalizePaymentService method', () => {
  const service = new FinalizePaymentService();

  it.each([
    ['omitted', undefined],
    ['null', null],
  ])('records OTHER when the method is %s', async (_label, method) => {
    const tx = buildTx({});

    await service.execute(tx as never, {
      ...input,
      staffUserId: undefined,
      method,
    });

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ method: PaymentMethod.OTHER }),
      }),
    );
  });

  it('keeps the method the caller provided', async () => {
    const tx = buildTx({});

    await service.execute(tx as never, {
      ...input,
      method: PaymentMethod.DEBIT_CARD,
    });

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ method: PaymentMethod.DEBIT_CARD }),
      }),
    );
  });
});
