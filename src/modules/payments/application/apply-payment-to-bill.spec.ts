import { Prisma } from '@prisma/client';
import { enqueueBoletaForPaidBill } from '../../billing/application/enqueue-boleta';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import { applyPaymentToBill } from './apply-payment-to-bill';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (
      tx: { bill: { findUniqueOrThrow: (args: unknown) => unknown } },
      id: string,
    ) => tx.bill.findUniqueOrThrow({ where: { id } }),
  ),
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

function buildTx(remainingAmount: number) {
  const executeRaw = jest.fn().mockResolvedValue(1);
  const tx = {
    $executeRaw: executeRaw,
    bill: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'bill-1',
        tableSessionId: 'session-1',
        subtotalAmount: new Prisma.Decimal(1000),
        tipAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(1000),
        remainingAmount: new Prisma.Decimal(remainingAmount),
      }),
      update: jest.fn().mockResolvedValue({}),
    },
  };

  return { tx, executeRaw };
}

jest.mock('../../billing/application/enqueue-boleta');

describe('applyPaymentToBill', () => {
  it('marks READY orders as DELIVERED when the bill is fully paid', async () => {
    const { tx, executeRaw } = buildTx(1000);

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(1000),
      new Prisma.Decimal(0),
    );

    expect(result.status).toBe('PAID');
    expect(enqueueBoletaForPaidBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const statement = executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('UPDATE order_items');
    expect(statement.sql).toContain('UPDATE orders');
    expect(statement.sql).toContain('UPDATE table_sessions');
    expect(statement.values).toEqual(
      expect.arrayContaining(['bill-1', 'session-1', 'READY', 'DELIVERED']),
    );
  });

  it('reuses a bill the caller already locked instead of locking and reading it again', async () => {
    jest.mocked(lockAndReadBill).mockClear();
    const { tx } = buildTx(1000);
    const locked = {
      id: 'bill-1',
      status: 'OPEN',
      tableSessionId: 'session-1',
      subtotalAmount: new Prisma.Decimal(1000),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(1000),
      remainingAmount: new Prisma.Decimal(1000),
      hasActiveDiscounts: false,
    };

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(400),
      new Prisma.Decimal(0),
      locked as never,
    );

    expect(lockAndReadBill).not.toHaveBeenCalled();
    expect(tx.bill.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(result.remainingAmount.toString()).toBe('600');
  });

  it('leaves orders untouched and enqueues no boleta on a partial payment', async () => {
    jest.mocked(enqueueBoletaForPaidBill).mockClear();
    const { tx, executeRaw } = buildTx(1000);

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(400),
      new Prisma.Decimal(0),
    );

    expect(result.status).toBe('PARTIALLY_PAID');
    expect(enqueueBoletaForPaidBill).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });
});

describe('applyPaymentToBill with a bill discount', () => {
  function buildDiscounted() {
    const update = jest.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(0),
      bill: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'bill-1',
          tableSessionId: 'session-1',
          subtotalAmount: new Prisma.Decimal(1000),
          discountAmount: new Prisma.Decimal(200),
          tipAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(800),
          remainingAmount: new Prisma.Decimal(800),
        }),
        update,
      },
    };

    return { tx, update };
  }

  it('closes the bill when the discounted balance is paid', async () => {
    const { tx, update } = buildDiscounted();

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(800),
      new Prisma.Decimal(0),
    );

    expect(result.status).toBe('PAID');
    expect(result.discountAmount.toString()).toBe('200');
    expect(update).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        totalAmount: new Prisma.Decimal(800),
        remainingAmount: new Prisma.Decimal(0),
      }),
    });
  });

  it('rejects a payment above the discounted balance', async () => {
    const { tx } = buildDiscounted();

    await expect(
      applyPaymentToBill(
        tx as never,
        'bill-1',
        new Prisma.Decimal(900),
        new Prisma.Decimal(0),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        message: expect.stringContaining('supera el saldo'),
        code: 'PAYMENT_EXCEEDS_REMAINING',
      },
    });
  });
});

describe('applyPaymentToBill on a resolved bill', () => {
  function buildResolved() {
    const update = jest.fn().mockResolvedValue({
      branchId: 'branch-1',
      branch: { restaurantId: 'restaurant-1' },
    });
    const auditCreate = jest.fn().mockResolvedValue({});
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      bill: { update },
      auditLog: { create: auditCreate },
    };

    return { tx, update, auditCreate };
  }

  function lockedBill(status: string, remaining: number) {
    return {
      id: 'bill-1',
      status,
      tableSessionId: 'session-1',
      subtotalAmount: new Prisma.Decimal(1000),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(1000),
      remainingAmount: new Prisma.Decimal(remaining),
      hasActiveDiscounts: false,
    };
  }

  it.each(['ABANDONED', 'VOID'])(
    'rejects a payment on a %s bill with BILL_NOT_PAYABLE before writing anything',
    async (status) => {
      const { tx, update, auditCreate } = buildResolved();

      await expect(
        applyPaymentToBill(
          tx as never,
          'bill-1',
          new Prisma.Decimal(500),
          new Prisma.Decimal(0),
          lockedBill(status, 1000) as never,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'BILL_NOT_PAYABLE',
          message: 'La cuenta ya no admite pagos: fue abandonada o anulada.',
        },
      });
      expect(update).not.toHaveBeenCalled();
      expect(auditCreate).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    },
  );

  it('still reports PAYMENT_EXCEEDS_REMAINING for a paid bill', async () => {
    const { tx } = buildResolved();

    await expect(
      applyPaymentToBill(
        tx as never,
        'bill-1',
        new Prisma.Decimal(500),
        new Prisma.Decimal(0),
        lockedBill('PAID', 0) as never,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PAYMENT_EXCEEDS_REMAINING' },
    });
  });

  it('records a captured payment above the balance keeping the status, flooring the balance at zero and auditing', async () => {
    jest.mocked(enqueueBoletaForPaidBill).mockClear();
    const { tx, update, auditCreate } = buildResolved();

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(1800),
      new Prisma.Decimal(0),
      lockedBill('ABANDONED', 600) as never,
      { allowResolvedBill: true },
    );

    expect(result.status).toBe('ABANDONED');
    expect(result.remainingAmount.toString()).toBe('0');
    expect(update).toHaveBeenCalledTimes(1);
    const data = (
      update.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(data).not.toHaveProperty('status');
    expect(data.remainingAmount).toEqual(new Prisma.Decimal(0));
    expect(enqueueBoletaForPaidBill).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate).toHaveBeenCalledWith({
      data: {
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        action: 'PAYMENT_ON_RESOLVED_BILL',
        entityType: 'Bill',
        entityId: 'bill-1',
        before: { status: 'ABANDONED', remainingAmount: '600' },
        after: {
          status: 'ABANDONED',
          remainingAmount: '0',
          paidAmount: '1800',
          tipDelta: '0',
        },
      },
    });
  });

  it('lowers the balance of a voided bill without flooring when the payment is smaller', async () => {
    const { tx, auditCreate } = buildResolved();

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(400),
      new Prisma.Decimal(100),
      lockedBill('VOID', 1000) as never,
      { allowResolvedBill: true },
    );

    expect(result.status).toBe('VOID');
    expect(result.tipAmount.toString()).toBe('100');
    expect(result.remainingAmount.toString()).toBe('700');
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  it('leaves open and partially paid bills untouched by the option and without audit', async () => {
    const { tx, auditCreate } = buildResolved();

    const result = await applyPaymentToBill(
      tx as never,
      'bill-1',
      new Prisma.Decimal(400),
      new Prisma.Decimal(0),
      lockedBill('PARTIALLY_PAID', 1000) as never,
      { allowResolvedBill: true },
    );

    expect(result.status).toBe('PARTIALLY_PAID');
    expect(auditCreate).not.toHaveBeenCalled();
  });
});
