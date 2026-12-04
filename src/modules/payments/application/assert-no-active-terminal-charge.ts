import { ConflictException } from '@nestjs/common';
import { type Prisma, TerminalChargeStatus } from '@prisma/client';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';

export const BILL_HAS_ACTIVE_CHARGE_CODE = 'BILL_HAS_ACTIVE_CHARGE';

export function activeChargeConflict(
  status: TerminalChargeStatus,
): ConflictException {
  return new ConflictException({
    message:
      status === TerminalChargeStatus.UNKNOWN
        ? 'La cuenta tiene un cobro con terminal sin confirmar. Resuélvelo desde el cobro antes de continuar.'
        : 'La cuenta tiene un cobro con terminal en curso. Espera el resultado o cancélalo antes de continuar.',
    code: BILL_HAS_ACTIVE_CHARGE_CODE,
  });
}

export function throwActiveChargeConflict(status: TerminalChargeStatus): never {
  throw activeChargeConflict(status);
}

export async function assertNoActiveTerminalCharge(
  client: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  const active = await client.terminalCharge.findFirst({
    where: { billId, status: { in: ACTIVE_CHARGE_STATUSES } },
    select: { status: true },
  });

  if (!active) {
    return;
  }

  throwActiveChargeConflict(active.status);
}
