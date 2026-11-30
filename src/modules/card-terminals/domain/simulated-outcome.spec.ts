import { PaymentMethod } from '@prisma/client';
import {
  simulatedCanCancel,
  simulatedOutcome,
  simulatedSuffix,
} from './simulated-outcome';

const base = {
  chargeId: 'a1b2c3d4-0000-4000-8000-000000000001',
  delayMs: 1000,
};

describe('simulatedOutcome', () => {
  it('espera hasta cumplir la demora', () => {
    expect(
      simulatedOutcome({ ...base, totalAmount: 5000, elapsedMs: 500 }),
    ).toEqual({ kind: 'WAITING' });
  });

  it('aprueba con datos de tarjeta deterministas', () => {
    const first = simulatedOutcome({
      ...base,
      totalAmount: 5000,
      elapsedMs: 2000,
    });
    const second = simulatedOutcome({
      ...base,
      totalAmount: 5000,
      elapsedMs: 9000,
    });

    expect(first).toEqual(second);
    expect(first.kind).toBe('APPROVED');

    if (first.kind === 'APPROVED') {
      expect([PaymentMethod.CREDIT_CARD, PaymentMethod.DEBIT_CARD]).toContain(
        first.approval.paymentMethod,
      );
      expect(first.approval.cardLast4).toMatch(/^\d{4}$/);
    }
  });

  it('rechaza cuando el total termina en 99', () => {
    expect(
      simulatedOutcome({ ...base, totalAmount: 5099, elapsedMs: 2000 }).kind,
    ).toBe('DECLINED');
  });

  it('no responde cuando termina en 98', () => {
    expect(() =>
      simulatedOutcome({ ...base, totalAmount: 5098, elapsedMs: 2000 }),
    ).toThrow();
  });

  it('nunca paga cuando termina en 97 y no se puede cancelar con 96', () => {
    expect(
      simulatedOutcome({ ...base, totalAmount: 5097, elapsedMs: 999999 }).kind,
    ).toBe('WAITING');
    expect(simulatedCanCancel(5096)).toBe(false);
    expect(simulatedCanCancel(5000)).toBe(true);
    expect(simulatedSuffix(5099)).toBe(99);
  });
});
