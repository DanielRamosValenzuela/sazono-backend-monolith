import type { CardTerminalAdapter, PaymentMethod } from '@prisma/client';

export const CARD_TERMINAL_ADAPTERS = Symbol('CARD_TERMINAL_ADAPTERS');

export type TerminalTarget = {
  id: string;
  externalId: string | null;
  config: Record<string, unknown>;
};

export type TerminalChargeRequest = {
  chargeId: string;
  restaurantId: string;
  totalAmount: number;
  currency: string;
  terminal: TerminalTarget;
  providerReference: string | null;
  sentAt: Date | null;
};

export type TerminalStartResult = {
  providerReference: string | null;
};

export type TerminalApproval = {
  providerReference: string;
  authorizationCode: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  paymentMethod: PaymentMethod;
};

export type TerminalPollResult =
  | { kind: 'WAITING' }
  | { kind: 'APPROVED'; approval: TerminalApproval }
  | { kind: 'DECLINED'; reason: string }
  | { kind: 'CANCELLED'; reason: string };

export class TerminalNotDeliveredError extends Error {}

export interface CardTerminalPort {
  readonly adapter: CardTerminalAdapter;

  start(request: TerminalChargeRequest): Promise<TerminalStartResult>;

  poll(request: TerminalChargeRequest): Promise<TerminalPollResult>;

  cancel(request: TerminalChargeRequest): Promise<{ cancelled: boolean }>;
}
