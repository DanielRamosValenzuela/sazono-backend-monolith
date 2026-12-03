import { ConflictException } from '@nestjs/common';
import type { TableSessionStatus } from '@prisma/client';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';

export const TABLE_SESSION_CLOSED_MESSAGE =
  'La mesa ya fue cerrada. Escanea el QR de nuevo para hacer un pedido nuevo.';

export function isQrOrderSessionActive(status: TableSessionStatus): boolean {
  return ACTIVE_TABLE_SESSION_STATUSES.includes(status);
}

export function assertQrOrderSessionActive(status: TableSessionStatus): void {
  if (!isQrOrderSessionActive(status)) {
    throw new ConflictException({
      message: TABLE_SESSION_CLOSED_MESSAGE,
      code: 'TABLE_SESSION_CLOSED',
    });
  }
}
