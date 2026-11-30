import type {
  CardTerminal,
  PaymentMethod,
  TerminalCharge,
  TerminalChargeStatus,
} from '@prisma/client';
import { isActiveCharge } from '../domain/terminal-charge-state';

export type TerminalChargeResponse = {
  id: string;
  billId: string;
  terminalId: string;
  terminalName: string | null;
  status: TerminalChargeStatus;
  active: boolean;
  amount: string;
  tipAmount: string;
  totalAmount: string;
  currency: string;
  providerReference: string | null;
  authorizationCode: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  paymentMethod: PaymentMethod | null;
  failureReason: string | null;
  manualResolution: boolean;
  resolutionNote: string | null;
  paymentId: string | null;
  sentAt: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
};

export function mapTerminalCharge(
  charge: TerminalCharge & { terminal?: Pick<CardTerminal, 'name'> | null },
): TerminalChargeResponse {
  return {
    id: charge.id,
    billId: charge.billId,
    terminalId: charge.terminalId,
    terminalName: charge.terminal?.name ?? null,
    status: charge.status,
    active: isActiveCharge(charge.status),
    amount: charge.amount.toString(),
    tipAmount: charge.tipAmount.toString(),
    totalAmount: charge.amount.add(charge.tipAmount).toString(),
    currency: charge.currency,
    providerReference: charge.providerReference,
    authorizationCode: charge.authorizationCode,
    cardBrand: charge.cardBrand,
    cardLast4: charge.cardLast4,
    paymentMethod: charge.paymentMethod,
    failureReason: charge.failureReason,
    manualResolution: charge.manualResolution,
    resolutionNote: charge.resolutionNote,
    paymentId: charge.paymentId,
    sentAt: charge.sentAt?.toISOString() ?? null,
    expiresAt: charge.expiresAt?.toISOString() ?? null,
    completedAt: charge.completedAt?.toISOString() ?? null,
    createdAt: charge.createdAt.toISOString(),
  };
}
