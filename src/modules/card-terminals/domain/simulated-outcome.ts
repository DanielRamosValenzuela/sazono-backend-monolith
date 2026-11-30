import { PaymentMethod } from '@prisma/client';
import type { TerminalPollResult } from '../application/ports/card-terminal.port';

export const SIMULATED_DECLINE_SUFFIX = 99;
export const SIMULATED_UNREACHABLE_SUFFIX = 98;
export const SIMULATED_NEVER_PAID_SUFFIX = 97;
export const SIMULATED_NOT_CANCELLABLE_SUFFIX = 96;

const BRANDS = ['Visa', 'Mastercard', 'Redcompra', 'Magna'];

function hashOf(id: string): number {
  let h = 0;

  for (const char of id) {
    h = (h * 31 + char.charCodeAt(0)) >>> 0;
  }

  return h;
}

export function simulatedSuffix(totalAmount: number): number {
  return Math.abs(Math.trunc(totalAmount)) % 100;
}

export function simulatedCanCancel(totalAmount: number): boolean {
  return simulatedSuffix(totalAmount) !== SIMULATED_NOT_CANCELLABLE_SUFFIX;
}

export function simulatedOutcome(input: {
  chargeId: string;
  totalAmount: number;
  elapsedMs: number;
  delayMs: number;
}): TerminalPollResult {
  const suffix = simulatedSuffix(input.totalAmount);

  if (suffix === SIMULATED_UNREACHABLE_SUFFIX) {
    throw new Error('El terminal simulado no responde.');
  }

  if (
    suffix === SIMULATED_NEVER_PAID_SUFFIX ||
    input.elapsedMs < input.delayMs
  ) {
    return { kind: 'WAITING' };
  }

  if (suffix === SIMULATED_DECLINE_SUFFIX) {
    return {
      kind: 'DECLINED',
      reason: 'Tarjeta rechazada por fondos insuficientes.',
    };
  }

  const hash = hashOf(input.chargeId);
  const debit = hash % 2 === 0;

  return {
    kind: 'APPROVED',
    approval: {
      providerReference: `SIM-${input.chargeId.replace(/-/g, '').slice(0, 12).toUpperCase()}`,
      authorizationCode: String(100000 + (hash % 900000)),
      cardBrand: BRANDS[hash % BRANDS.length] ?? null,
      cardLast4: String(1000 + (hash % 9000)),
      paymentMethod: debit
        ? PaymentMethod.DEBIT_CARD
        : PaymentMethod.CREDIT_CARD,
    },
  };
}
