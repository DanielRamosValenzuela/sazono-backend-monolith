import { ConflictException } from '@nestjs/common';
import { PaymentAttemptStatus, Prisma } from '@prisma/client';
import {
  evaluateAttemptReplay,
  findAttemptByKey,
  IDEMPOTENT_REPLAY_WINDOW_MS,
  type KeyedPaymentAttempt,
} from './payment-attempt-idempotency';

const NOW = new Date('2026-12-05T12:00:00.000Z');

function makeAttempt(
  overrides: Partial<KeyedPaymentAttempt> = {},
): KeyedPaymentAttempt {
  return {
    id: 'attempt-1',
    orderId: null,
    billId: 'bill-1',
    billSplitParticipantId: null,
    amount: new Prisma.Decimal(5500),
    tipAmount: new Prisma.Decimal(500),
    status: PaymentAttemptStatus.SUCCEEDED,
    providerReference: 'ORD1',
    payment: { id: 'payment-1', billId: 'bill-1' },
    ...overrides,
  } as unknown as KeyedPaymentAttempt;
}

const expectedTip = { tipAmount: new Prisma.Decimal(500) };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConflictException);

    return ((error as ConflictException).getResponse() as { code: string })
      .code;
  }

  return undefined;
}

describe('findAttemptByKey', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('acota por clave, ultimas 24 horas y la mesa del QR', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);

    await findAttemptByKey(
      { paymentAttempt: { findFirst } } as never,
      'key-12345',
      {
        tableId: 'table-1',
      },
    );

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        idempotencyKey: 'key-12345',
        createdAt: {
          gte: new Date(NOW.getTime() - IDEMPOTENT_REPLAY_WINDOW_MS),
        },
        bill: { tableSession: { tableId: 'table-1' } },
      },
      include: { payment: true },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('acota por cuenta cuando recibe billId', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);

    await findAttemptByKey(
      { paymentAttempt: { findFirst } } as never,
      'key-12345',
      {
        billId: 'bill-1',
      },
    );

    const where = (
      findFirst.mock.calls[0] as [{ where: Record<string, unknown> }]
    )[0].where;

    expect(where).toMatchObject({
      idempotencyKey: 'key-12345',
      billId: 'bill-1',
    });
    expect(where).not.toHaveProperty('bill');
  });

  it('una ventana de 24 horas deja fuera un intento de hace 25 horas', () => {
    expect(IDEMPOTENT_REPLAY_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(NOW.getTime() - 25 * 60 * 60 * 1000).toBeLessThan(
      NOW.getTime() - IDEMPOTENT_REPLAY_WINDOW_MS,
    );
  });
});

describe('evaluateAttemptReplay', () => {
  it('sin intento devuelve null', () => {
    expect(evaluateAttemptReplay(null, expectedTip)).toBeNull();
  });

  it('un intento SUCCEEDED con pago devuelve el pago original', () => {
    const attempt = makeAttempt();

    expect(evaluateAttemptReplay(attempt, expectedTip)).toEqual({
      payment: attempt.payment,
      attempt,
    });
  });

  it('acepta el mismo pedido, participante y monto', () => {
    expect(
      evaluateAttemptReplay(makeAttempt({ orderId: 'order-1' }), {
        ...expectedTip,
        orderId: 'order-1',
      }),
    ).not.toBeNull();
    expect(
      evaluateAttemptReplay(makeAttempt({ billSplitParticipantId: 'p-1' }), {
        ...expectedTip,
        participantId: 'p-1',
      }),
    ).not.toBeNull();
    expect(
      evaluateAttemptReplay(makeAttempt(), {
        ...expectedTip,
        totalAmount: new Prisma.Decimal(5500),
      }),
    ).not.toBeNull();
  });

  it.each([
    [
      'otro pedido',
      makeAttempt({ orderId: 'order-1' }),
      { ...expectedTip, orderId: 'order-2' },
    ],
    [
      'pedido esperado sin pedido en el intento',
      makeAttempt(),
      { ...expectedTip, orderId: 'order-1' },
    ],
    [
      'intento de pedido en ruta de cuenta',
      makeAttempt({ orderId: 'order-1' }),
      expectedTip,
    ],
    [
      'otro participante',
      makeAttempt({ billSplitParticipantId: 'p-1' }),
      { ...expectedTip, participantId: 'p-2' },
    ],
    ['otra propina', makeAttempt(), { tipAmount: new Prisma.Decimal(900) }],
    [
      'otro monto',
      makeAttempt(),
      { ...expectedTip, totalAmount: new Prisma.Decimal(7000) },
    ],
    [
      'intento sin propina guardada',
      makeAttempt({ tipAmount: null }),
      expectedTip,
    ],
  ])(
    'un contexto distinto (%s) responde PAYMENT_IDEMPOTENCY_KEY_REUSED',
    (_name, attempt, expected) => {
      expect(codeOf(() => evaluateAttemptReplay(attempt, expected))).toBe(
        'PAYMENT_IDEMPOTENCY_KEY_REUSED',
      );
    },
  );

  it('PENDING sin referencia de pasarela responde PAYMENT_IN_PROGRESS', () => {
    expect(
      codeOf(() =>
        evaluateAttemptReplay(
          makeAttempt({
            status: PaymentAttemptStatus.PENDING,
            providerReference: null,
            payment: null,
          }),
          expectedTip,
        ),
      ),
    ).toBe('PAYMENT_IN_PROGRESS');
  });

  it('PENDING con referencia de pasarela responde PAYMENT_IN_REVIEW', () => {
    expect(
      codeOf(() =>
        evaluateAttemptReplay(
          makeAttempt({
            status: PaymentAttemptStatus.PENDING,
            providerReference: 'ORD9',
            payment: null,
          }),
          expectedTip,
        ),
      ),
    ).toBe('PAYMENT_IN_REVIEW');
  });

  it.each([
    [
      'FAILED',
      makeAttempt({ status: PaymentAttemptStatus.FAILED, payment: null }),
    ],
    [
      'CANCELLED',
      makeAttempt({ status: PaymentAttemptStatus.CANCELLED, payment: null }),
    ],
    ['SUCCEEDED sin pago', makeAttempt({ payment: null })],
  ])('%s responde PAYMENT_IDEMPOTENCY_KEY_REUSED', (_name, attempt) => {
    expect(codeOf(() => evaluateAttemptReplay(attempt, expectedTip))).toBe(
      'PAYMENT_IDEMPOTENCY_KEY_REUSED',
    );
  });
});
