import { TerminalChargeStatus } from '@prisma/client';

export const ACTIVE_CHARGE_STATUSES: TerminalChargeStatus[] = [
  TerminalChargeStatus.PENDING,
  TerminalChargeStatus.SENT,
  TerminalChargeStatus.UNKNOWN,
];

export const POLLABLE_CHARGE_STATUSES: TerminalChargeStatus[] = [
  TerminalChargeStatus.PENDING,
  TerminalChargeStatus.SENT,
];

export const CANCELLABLE_CHARGE_STATUSES: TerminalChargeStatus[] = [
  TerminalChargeStatus.PENDING,
  TerminalChargeStatus.SENT,
];

export function isActiveCharge(status: TerminalChargeStatus): boolean {
  return ACTIVE_CHARGE_STATUSES.includes(status);
}

export function isPollableCharge(status: TerminalChargeStatus): boolean {
  return POLLABLE_CHARGE_STATUSES.includes(status);
}

export function isCancellableCharge(status: TerminalChargeStatus): boolean {
  return CANCELLABLE_CHARGE_STATUSES.includes(status);
}

export function isWholeClp(value: { isInteger(): boolean }): boolean {
  return value.isInteger();
}
