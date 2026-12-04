import { type Prisma, TerminalChargeStatus } from '@prisma/client';
import {
  assertNoPaymentBlockers,
  readPaymentGuards,
} from './read-payment-guards';

function buildTx(row: unknown) {
  const queryRaw = jest.fn().mockResolvedValue(row === null ? [] : [row]);

  return {
    tx: { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient,
    queryRaw,
  };
}

const clear = {
  activeChargeStatus: null,
  paymentInReview: false,
  idempotentPaymentExists: false,
};

describe('readPaymentGuards', () => {
  it('reads the terminal charge, the in-review attempt and the idempotent payment in a single statement', async () => {
    const { tx, queryRaw } = buildTx({
      activeChargeStatus: TerminalChargeStatus.SENT,
      paymentInReview: true,
      idempotentPaymentExists: true,
    });

    const guards = await readPaymentGuards(tx, 'bill-1', {
      provider: 'MANUAL',
      providerReference: 'manual-idem-bill-1-key',
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(guards).toEqual({
      activeChargeStatus: TerminalChargeStatus.SENT,
      paymentInReview: true,
      idempotentPaymentExists: true,
    });
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('FROM terminal_charges');
    expect(statement.sql).toContain('FROM payment_attempts');
    expect(statement.sql).toContain('FROM payments');
    expect(statement.values).toEqual(
      expect.arrayContaining([
        'bill-1',
        TerminalChargeStatus.PENDING,
        TerminalChargeStatus.SENT,
        TerminalChargeStatus.UNKNOWN,
        'MERCADO_PAGO',
        'PENDING',
        'MANUAL',
        'manual-idem-bill-1-key',
      ]),
    );
  });

  it('never treats finished terminal charges as active', async () => {
    const { tx, queryRaw } = buildTx(clear);

    await readPaymentGuards(tx, 'bill-1', null);

    const values = (queryRaw.mock.calls[0][0] as Prisma.Sql).values;
    expect(values).not.toContain(TerminalChargeStatus.APPROVED);
    expect(values).not.toContain(TerminalChargeStatus.DECLINED);
    expect(values).not.toContain(TerminalChargeStatus.CANCELLED);
    expect(values).not.toContain(TerminalChargeStatus.EXPIRED);
  });

  it('binds null instead of a reference when there is no idempotency key', async () => {
    const { tx, queryRaw } = buildTx(clear);

    const guards = await readPaymentGuards(tx, 'bill-1', null);

    expect(guards).toEqual(clear);
    const values = (queryRaw.mock.calls[0][0] as Prisma.Sql).values;
    expect(values.filter((value) => value === null)).toHaveLength(2);
  });

  it('answers all clear when the query returns no row', async () => {
    const { tx } = buildTx(null);

    await expect(readPaymentGuards(tx, 'bill-1', null)).resolves.toEqual(clear);
  });
});

function thrownBy(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
}

describe('assertNoPaymentBlockers', () => {
  it('lets the payment through when nothing blocks it', () => {
    expect(thrownBy(() => assertNoPaymentBlockers(clear))).toBeUndefined();
  });

  it('answers 409 PAYMENT_IN_REVIEW while a Mercado Pago attempt is in review', () => {
    expect(
      thrownBy(() =>
        assertNoPaymentBlockers({ ...clear, paymentInReview: true }),
      ),
    ).toMatchObject({ status: 409, response: { code: 'PAYMENT_IN_REVIEW' } });
  });

  it('answers 409 BILL_HAS_ACTIVE_CHARGE with the unconfirmed wording for an UNKNOWN charge', () => {
    const error = thrownBy(() =>
      assertNoPaymentBlockers({
        ...clear,
        activeChargeStatus: TerminalChargeStatus.UNKNOWN,
      }),
    );

    expect(error).toMatchObject({
      status: 409,
      response: { code: 'BILL_HAS_ACTIVE_CHARGE' },
    });
    expect(
      (error as { response: { message: string } }).response.message,
    ).toContain('sin confirmar');
  });

  it('answers 409 BILL_HAS_ACTIVE_CHARGE with the in-progress wording for a SENT charge', () => {
    const error = thrownBy(() =>
      assertNoPaymentBlockers({
        ...clear,
        activeChargeStatus: TerminalChargeStatus.SENT,
      }),
    );

    expect(
      (error as { response: { message: string } }).response.message,
    ).toContain('en curso');
  });

  it('reports the in-review attempt first when both blockers exist', () => {
    expect(
      thrownBy(() =>
        assertNoPaymentBlockers({
          activeChargeStatus: TerminalChargeStatus.SENT,
          paymentInReview: true,
          idempotentPaymentExists: false,
        }),
      ),
    ).toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });
  });
});
