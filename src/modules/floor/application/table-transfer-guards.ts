import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  Role,
  TableStatus,
  type Prisma,
  type TableSessionStatus,
} from '@prisma/client';
import { PRE_PRODUCTION_ORDER_STATUSES } from '../../orders/domain/order-status-groups';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';

export const MOVE_TABLE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.WAITER,
  Role.CASHIER,
];

export const MERGE_TABLE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
];

export const PAYMENT_IN_PROGRESS_CODE = 'PAYMENT_IN_PROGRESS';

export function tableSessionNotActiveError(): ConflictException {
  return new ConflictException({
    message: 'La mesa ya fue cerrada o marcada como abandonada.',
    code: 'TABLE_SESSION_NOT_ACTIVE',
  });
}

export function tableOccupiedError(): ConflictException {
  return new ConflictException({
    message: 'La mesa destino ya tiene una cuenta abierta.',
    code: 'TABLE_OCCUPIED',
  });
}

export function tableSessionTableChangedError(
  currentTableId: string,
): ConflictException {
  return new ConflictException({
    message: 'Esta cuenta ya fue movida a otra mesa. Actualiza la pantalla.',
    code: 'TABLE_SESSION_TABLE_CHANGED',
    currentTableId,
  });
}

export function assertTransferableSession(session: {
  status: TableSessionStatus;
  isCounter: boolean;
}): void {
  if (session.isCounter) {
    throw new BadRequestException({
      message: 'Las cuentas de mostrador no se pueden mover ni unir.',
      code: 'COUNTER_SESSION_NOT_MOVABLE',
    });
  }

  if (!ACTIVE_TABLE_SESSION_STATUSES.includes(session.status)) {
    throw tableSessionNotActiveError();
  }
}

export function assertMoveTarget<
  T extends { isVirtual: boolean; status: TableStatus },
>(target: T | null): T {
  if (!target) {
    throw new NotFoundException({
      message: 'La mesa destino no existe.',
      code: 'TABLE_NOT_FOUND',
    });
  }

  if (target.isVirtual) {
    throw new BadRequestException({
      message: 'No se puede usar la mesa de mostrador para esto.',
      code: 'TABLE_VIRTUAL',
    });
  }

  assertTargetEnabled(target);

  return target;
}

export function assertTargetEnabled(target: { status: TableStatus }): void {
  if (target.status === TableStatus.DISABLED) {
    throw new BadRequestException({
      message: 'La mesa destino está deshabilitada.',
      code: 'TABLE_DISABLED',
    });
  }
}

export async function assertNoPendingQrPayment(
  tx: Prisma.TransactionClient,
  tableSessionId: string,
): Promise<void> {
  const orderCount = await tx.order.count({
    where: { tableSessionId, status: { in: PRE_PRODUCTION_ORDER_STATUSES } },
  });

  if (orderCount > 0) {
    throw pendingQrPaymentError(orderCount);
  }
}

export function pendingQrPaymentError(orderCount: number): ConflictException {
  return new ConflictException({
    message:
      'Hay pedidos del QR esperando pago. Espera a que paguen o cancélalos antes de continuar.',
    code: 'SESSION_HAS_PENDING_QR_PAYMENT',
    orderCount,
  });
}
