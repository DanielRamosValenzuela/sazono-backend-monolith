import { PaymentMethod } from '@prisma/client';
import type { TerminalPollResult } from '../application/ports/card-terminal.port';

export const POINT_DEFAULT_PRINT = 'no_ticket';
export const POINT_VIRTUAL_TERMINAL_SERIAL = 'SBX0000001';

export type PointOrderPayment = {
  id?: string;
  status?: string;
  status_detail?: string;
  reference_id?: string;
  payment_method?: {
    id?: string;
    type?: string;
    installments?: number;
  };
};

export type PointOrder = {
  id?: string;
  status?: string;
  status_detail?: string;
  transactions?: { payments?: PointOrderPayment[] };
};

export function pointExpirationTime(timeoutMs: number): string {
  const minutes = Math.max(1, Math.ceil(timeoutMs / 60_000));

  return `PT${minutes}M`;
}

export function buildPointOrderBody(input: {
  chargeId: string;
  totalAmount: number;
  terminalId: string;
  timeoutMs: number;
  printOnTerminal: string;
}): Record<string, unknown> {
  return {
    type: 'point',
    external_reference: input.chargeId,
    expiration_time: pointExpirationTime(input.timeoutMs),
    transactions: { payments: [{ amount: String(input.totalAmount) }] },
    config: {
      point: {
        terminal_id: input.terminalId,
        print_on_terminal: input.printOnTerminal,
      },
    },
  };
}

function paymentOf(order: PointOrder): PointOrderPayment | undefined {
  return order.transactions?.payments?.[0];
}

function methodOf(type: string | undefined): PaymentMethod {
  return type === 'debit_card'
    ? PaymentMethod.DEBIT_CARD
    : PaymentMethod.CREDIT_CARD;
}

function brandOf(id: string | undefined): string | null {
  if (!id) {
    return null;
  }

  return id.charAt(0).toUpperCase() + id.slice(1);
}

export function mapPointOrder(order: PointOrder): TerminalPollResult {
  const payment = paymentOf(order);
  const detail = payment?.status_detail ?? order.status_detail ?? order.status;

  switch (order.status) {
    case 'processed':
      return {
        kind: 'APPROVED',
        approval: {
          providerReference: order.id ?? '',
          authorizationCode: payment?.reference_id ?? null,
          cardBrand: brandOf(payment?.payment_method?.id),
          cardLast4: null,
          paymentMethod: methodOf(payment?.payment_method?.type),
        },
      };
    case 'failed':
      return {
        kind: 'DECLINED',
        reason: `Rechazado por Mercado Pago Point (${detail ?? 'sin detalle'}).`,
      };
    case 'canceled':
      return {
        kind: 'CANCELLED',
        reason: `Cancelado en Mercado Pago Point (${detail ?? 'sin detalle'}).`,
      };
    case 'expired':
      return {
        kind: 'CANCELLED',
        reason:
          'La orden expiro en Mercado Pago Point sin que el cliente pagara.',
      };
    default:
      return { kind: 'WAITING' };
  }
}
