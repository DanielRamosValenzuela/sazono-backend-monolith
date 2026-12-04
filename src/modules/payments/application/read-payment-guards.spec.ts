import {
  BillSplitParticipantStatus,
  type Prisma,
  TerminalChargeStatus,
} from '@prisma/client';
import {
  assertNoActiveCharge,
  assertNoPaymentBlockers,
  type PaymentGuards,
  readPaymentGuards,
} from './read-payment-guards';

function buildTx(row: unknown) {
  const queryRaw = jest.fn().mockResolvedValue(row === null ? [] : [row]);

  return {
    tx: { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient,
    queryRaw,
  };
}

const clearRow = {
  activeChargeStatus: null,
  paymentInReview: false,
  idempotentPaymentExists: false,
  participant: null,
  inFlightAttempt: false,
};

const clear: PaymentGuards = { ...clearRow };

describe('readPaymentGuards', () => {
  it('reads every guard of the bill in a single statement', async () => {
    const { tx, queryRaw } = buildTx({
      ...clearRow,
      activeChargeStatus: TerminalChargeStatus.SENT,
      paymentInReview: true,
      idempotentPaymentExists: true,
    });

    const guards = await readPaymentGuards(tx, 'bill-1', {
      idempotentPayment: {
        provider: 'MANUAL',
        providerReference: 'manual-idem-bill-1-key',
      },
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(guards).toMatchObject({
      activeChargeStatus: TerminalChargeStatus.SENT,
      paymentInReview: true,
      idempotentPaymentExists: true,
      participant: null,
      inFlightAttempt: false,
    });
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('FROM terminal_charges');
    expect(statement.sql).toContain('FROM payment_attempts');
    expect(statement.sql).toContain('FROM payments');
    expect(statement.sql).toContain('FROM bill_split_participants');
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
    const { tx, queryRaw } = buildTx(clearRow);

    await readPaymentGuards(tx, 'bill-1');

    const values = (queryRaw.mock.calls[0][0] as Prisma.Sql).values;
    expect(values).not.toContain(TerminalChargeStatus.APPROVED);
    expect(values).not.toContain(TerminalChargeStatus.DECLINED);
    expect(values).not.toContain(TerminalChargeStatus.CANCELLED);
    expect(values).not.toContain(TerminalChargeStatus.EXPIRED);
  });

  it('binds no reference, participant or order when nothing was asked', async () => {
    const { tx, queryRaw } = buildTx(clearRow);

    const guards = await readPaymentGuards(tx, 'bill-1');

    expect(guards).toEqual(clear);
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.values.filter((value) => value === null)).toHaveLength(5);
    expect(statement.sql).toContain('WHERE FALSE');
  });

  it('parses the split participant into decimals', async () => {
    const { tx, queryRaw } = buildTx({
      ...clearRow,
      participant: {
        status: BillSplitParticipantStatus.PARTIALLY_PAID,
        allocatedAmount: '11800.00',
        paidAmount: '2000.00',
      },
    });

    const guards = await readPaymentGuards(tx, 'bill-1', {
      participantId: 'participant-1',
    });

    expect(guards.participant?.status).toBe(
      BillSplitParticipantStatus.PARTIALLY_PAID,
    );
    expect(guards.participant?.allocatedAmount.toString()).toBe('11800');
    expect(guards.participant?.paidAmount.toString()).toBe('2000');
    expect((queryRaw.mock.calls[0][0] as Prisma.Sql).values).toContain(
      'participant-1',
    );
  });

  it('looks for a duplicate attempt of the order or of the participant inside the window', async () => {
    const since = new Date('2026-12-03T12:00:00.000Z');
    const { tx, queryRaw } = buildTx({ ...clearRow, inFlightAttempt: true });

    const guards = await readPaymentGuards(tx, 'bill-1', {
      inFlight: { orderId: 'order-1', since },
    });

    expect(guards.inFlightAttempt).toBe(true);
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('WHERE TRUE');
    expect(statement.sql).toContain('fa.provider_reference IS NULL');
    expect(statement.values).toEqual(
      expect.arrayContaining(['order-1', since]),
    );
  });

  it('answers all clear when the query returns no row', async () => {
    const { tx } = buildTx(null);

    await expect(readPaymentGuards(tx, 'bill-1')).resolves.toEqual(clear);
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
          ...clear,
          activeChargeStatus: TerminalChargeStatus.SENT,
          paymentInReview: true,
        }),
      ),
    ).toMatchObject({ response: { code: 'PAYMENT_IN_REVIEW' } });
  });
});

describe('assertNoActiveCharge', () => {
  it('ignores an attempt in review because only staff offline payments care about it', () => {
    expect(
      thrownBy(() => assertNoActiveCharge({ ...clear, paymentInReview: true })),
    ).toBeUndefined();
  });

  it('blocks on an active terminal charge', () => {
    expect(
      thrownBy(() =>
        assertNoActiveCharge({
          ...clear,
          activeChargeStatus: TerminalChargeStatus.PENDING,
        }),
      ),
    ).toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });
  });
});
