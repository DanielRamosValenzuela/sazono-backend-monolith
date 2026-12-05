import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { PAYMENT_IN_PROGRESS_WINDOW_MS } from '../../billing/application/bill-discount-support';
import {
  type BillContext,
  assertNoActiveCharge,
  lockBillContext,
} from '../../billing/application/lock-bill-context';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import { mergeBillInto } from '../../billing/application/merge-bills';
import { PRE_PRODUCTION_ORDER_STATUSES } from '../../orders/domain/order-status-groups';
import { retargetStationTicketPrints } from '../../printing/application/retarget-station-ticket-print';
import { formatPlaceLabel } from '../../printing/domain/receipt-builder';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import type {
  MergeTableSessionsDto,
  MergeTableSessionsResponseDto,
} from '../presentation/http/dto/floor.dto';
import {
  findLiveSessionOrders,
  ordersInKitchen,
} from './settle-session-orders';
import { TableAssistanceService } from './table-assistance.service';
import {
  MERGE_TABLE_ROLES,
  PAYMENT_IN_PROGRESS_CODE,
  pendingQrPaymentError,
  tableSessionNotActiveError,
} from './table-transfer-guards';

const TARGET_PAYABLE_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

type GuardCounts = {
  payments: number;
  pendingAttempts: number;
  pendingQr: number;
};

type MergedAudit = {
  targetTableSessionId?: string;
  targetTableId?: string;
  targetBillId?: string;
  mergedOrderIds?: string[];
  mergedItemCount?: number;
  mergedAmount?: string;
};

const conflict = (message: string, code: string) =>
  new ConflictException({ message, code });

const billSummary = (bill: BillContext) => ({
  billId: bill.id,
  status: bill.status,
  totalAmount: bill.totalAmount.toString(),
  remainingAmount: bill.remainingAmount.toString(),
});

function assertMergeableBill(bill: BillContext): void {
  if (bill.hasActiveDiscounts) {
    throw conflict(
      'Una de las cuentas tiene un descuento activo. Anúlalo antes de unirlas.',
      'MERGE_BILL_HAS_DISCOUNT',
    );
  }

  if (bill.hasActiveSplit) {
    throw conflict(
      'Una de las cuentas tiene una división activa. Cancélala antes de unirlas.',
      'MERGE_BILL_HAS_SPLIT',
    );
  }

  assertNoActiveCharge(bill);
}

@Injectable()
export class MergeTableSessionsService {
  private readonly logger = new Logger(MergeTableSessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly tableAssistanceService: TableAssistanceService,
  ) {}

  async execute(
    authUser: JwtPayload,
    sourceSessionId: string,
    dto: MergeTableSessionsDto,
  ): Promise<MergeTableSessionsResponseDto> {
    const targetSessionId = dto.targetTableSessionId;

    if (sourceSessionId === targetSessionId) {
      throw new BadRequestException({
        message: 'Elige otra mesa para unir.',
        code: 'MERGE_SAME_SESSION',
      });
    }

    const sessions = await this.prisma.tableSession.findMany({
      where: { id: { in: [sourceSessionId, targetSessionId] } },
      include: { bill: true, table: { select: { id: true, code: true } } },
      relationLoadStrategy: 'join',
    });
    const source = sessions.find((session) => session.id === sourceSessionId);
    const target = sessions.find((session) => session.id === targetSessionId);

    if (!source || !target || target.branchId !== source.branchId) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      source.branchId,
      MERGE_TABLE_ROLES,
    );

    if (source.isCounter || target.isCounter) {
      throw new BadRequestException({
        message: 'Las cuentas de mostrador no se pueden mover ni unir.',
        code: 'COUNTER_SESSION_NOT_MOVABLE',
      });
    }

    if (!source.bill || !target.bill) {
      throw conflict(
        'Una de las mesas no tiene cuenta.',
        'MERGE_SESSION_WITHOUT_BILL',
      );
    }

    const sourceBillId = source.bill.id;
    const targetBillId = target.bill.id;
    const sourceBillNumber = source.bill.number;
    const targetBillNumber = target.bill.number;

    const result = await mapBillLockConflict(
      this.prisma.$transaction(
        async (tx): Promise<MergeTableSessionsResponseDto> => {
          const contexts: Record<string, BillContext> = {};

          for (const id of [sourceBillId, targetBillId].sort()) {
            contexts[id] = await lockBillContext(tx, id);
          }

          const sourceBill = contexts[sourceBillId];
          const targetBill = contexts[targetBillId];
          const current = await tx.tableSession.findMany({
            where: { id: { in: [sourceSessionId, targetSessionId] } },
            select: {
              id: true,
              status: true,
              tableId: true,
              table: { select: { code: true } },
            },
          });
          const sourceRow = current.find(
            (session) => session.id === sourceSessionId,
          );
          const targetRow = current.find(
            (session) => session.id === targetSessionId,
          );
          const isActive = (
            row: (typeof current)[number] | undefined,
          ): row is (typeof current)[number] =>
            row !== undefined &&
            ACTIVE_TABLE_SESSION_STATUSES.includes(row.status);

          if (!isActive(sourceRow)) {
            const previous = await tx.auditLog.findFirst({
              where: {
                entityType: 'TableSession',
                entityId: sourceSessionId,
                action: 'TABLE_SESSIONS_MERGED',
                after: {
                  path: ['targetTableSessionId'],
                  equals: targetSessionId,
                },
              },
              orderBy: { createdAt: 'desc' },
            });

            if (!previous) {
              throw tableSessionNotActiveError();
            }

            const after = (previous.after ?? {}) as MergedAudit;

            return {
              merged: false,
              sourceTableSessionId: sourceSessionId,
              sourceTableId: source.tableId,
              targetTableSessionId: targetSessionId,
              targetTableId: after.targetTableId ?? target.tableId,
              targetBillId: after.targetBillId ?? targetBillId,
              mergedOrderCount: after.mergedOrderIds?.length ?? 0,
              mergedItemCount: after.mergedItemCount ?? 0,
              mergedAmount: after.mergedAmount ?? '0',
              bill: billSummary(targetBill),
            };
          }

          if (!isActive(targetRow)) {
            throw conflict(
              'La mesa destino ya fue cerrada.',
              'MERGE_TARGET_NOT_ACTIVE',
            );
          }

          const sourceTable = {
            id: sourceRow.tableId,
            code: sourceRow.table.code,
          };
          const targetTable = {
            id: targetRow.tableId,
            code: targetRow.table.code,
          };
          const closeReason = `Cuenta unida a la mesa ${targetTable.code}${
            targetBillNumber === null ? '' : ` (cuenta #${targetBillNumber})`
          }`;

          if (!TARGET_PAYABLE_STATUSES.includes(targetBill.status)) {
            throw conflict(
              'La cuenta destino ya está pagada. Cierra esa mesa.',
              'MERGE_TARGET_PAID',
            );
          }

          assertMergeableBill(targetBill);

          if (
            sourceBill.status !== BillStatus.OPEN ||
            sourceBill.tipAmount.gt(0) ||
            !sourceBill.totalAmount.eq(sourceBill.remainingAmount)
          ) {
            throw conflict(
              'La cuenta que se une ya tiene pagos, propina o descuento. Abre la otra mesa y únela a esta.',
              'MERGE_SOURCE_HAS_PAYMENTS',
            );
          }

          assertMergeableBill(sourceBill);

          const [guards] = await tx.$queryRaw<GuardCounts[]>(Prisma.sql`
            SELECT
              (SELECT count(*)::int FROM payments
                WHERE bill_id = ${sourceBillId}::uuid
                  AND status::text IN ('PENDING', 'AUTHORIZED', 'PAID', 'REFUNDED')) AS "payments",
              (SELECT count(*)::int FROM payment_attempts
                WHERE bill_id IN (${sourceBillId}::uuid, ${targetBillId}::uuid)
                  AND status::text = 'PENDING'
                  AND created_at > ${new Date(Date.now() - PAYMENT_IN_PROGRESS_WINDOW_MS)}) AS "pendingAttempts",
              (SELECT count(*)::int FROM orders
                WHERE table_session_id = ${sourceSessionId}::uuid
                  AND status::text = ANY(${PRE_PRODUCTION_ORDER_STATUSES}::text[])) AS "pendingQr"
          `);

          if (guards.payments > 0) {
            throw conflict(
              'La cuenta que se une ya tiene pagos, propina o descuento. Abre la otra mesa y únela a esta.',
              'MERGE_SOURCE_HAS_PAYMENTS',
            );
          }

          if (guards.pendingAttempts > 0) {
            throw conflict(
              'Hay un pago en curso sobre una de las cuentas. Espera unos minutos e inténtalo de nuevo.',
              PAYMENT_IN_PROGRESS_CODE,
            );
          }

          if (guards.pendingQr > 0) {
            throw pendingQrPaymentError(guards.pendingQr);
          }

          const liveOrders = await findLiveSessionOrders(tx, sourceSessionId);
          const orderIds = ordersInKitchen(liveOrders).map((order) => order.id);
          const mergedOrders = await tx.order.findMany({
            where: { billId: sourceBillId },
            select: { id: true },
          });
          const now = new Date();
          const merged = await mergeBillInto(tx, {
            source: sourceBill,
            target: targetBill,
            targetSessionId,
            actorStaffUserId: context.staffUserId,
            closeReason,
            now,
          });

          await tx.tableSession.update({
            where: { id: sourceSessionId },
            data: {
              status: TableSessionStatus.CLOSED,
              closedByStaffUserId: context.staffUserId,
              closeReason,
              closedAt: now,
            },
          });

          const guestCount =
            source.guestCount === null && target.guestCount === null
              ? null
              : (source.guestCount ?? 0) + (target.guestCount ?? 0);

          await tx.tableSession.update({
            where: { id: targetSessionId },
            data: { guestCount },
          });
          await tx.table.update({
            where: { id: sourceTable.id },
            data: { status: TableStatus.AVAILABLE },
          });

          await retargetStationTicketPrints(tx, {
            orderIds,
            fromLabel: formatPlaceLabel(false, null, sourceTable.code),
            toLabel: formatPlaceLabel(false, null, targetTable.code),
            actorStaffUserId: context.staffUserId,
          });

          const mergedAmount = merged.mergedAmount.toString();
          const actor = {
            restaurantId: context.restaurantId,
            branchId: source.branchId,
            actorStaffUserId: context.staffUserId,
            actorRole: highestRole(context.roles),
            entityType: 'TableSession',
          };

          await this.auditService.record(tx, {
            ...actor,
            action: 'TABLE_SESSIONS_MERGED',
            entityId: sourceSessionId,
            before: {
              tableId: sourceTable.id,
              tableCode: sourceTable.code,
              billId: sourceBillId,
              billNumber: sourceBillNumber,
              subtotal: mergedAmount,
            },
            after: {
              targetTableSessionId: targetSessionId,
              targetTableId: targetTable.id,
              targetTableCode: targetTable.code,
              targetBillId,
              mergedOrderIds: mergedOrders.map((order) => order.id),
              mergedItemCount: merged.mergedItemCount,
              mergedAmount,
            },
            reason: closeReason,
          });
          await this.auditService.record(tx, {
            ...actor,
            action: 'TABLE_SESSION_MERGE_RECEIVED',
            entityId: targetSessionId,
            after: {
              sourceTableSessionId: sourceSessionId,
              sourceTableCode: sourceTable.code,
              mergedAmount,
              newTotal: merged.newTotal.toString(),
              newRemaining: merged.newRemaining.toString(),
            },
          });

          return {
            merged: true,
            sourceTableSessionId: sourceSessionId,
            sourceTableId: sourceTable.id,
            targetTableSessionId: targetSessionId,
            targetTableId: targetTable.id,
            targetBillId,
            mergedOrderCount: merged.mergedOrderCount,
            mergedItemCount: merged.mergedItemCount,
            mergedAmount,
            bill: {
              billId: targetBillId,
              status: merged.newStatus,
              totalAmount: merged.newTotal.toString(),
              remainingAmount: merged.newRemaining.toString(),
            },
          };
        },
      ),
    );

    if (result.merged) {
      await this.discardAssistance(result.sourceTableId, sourceSessionId);
    }

    return result;
  }

  private async discardAssistance(
    tableId: string,
    tableSessionId: string,
  ): Promise<void> {
    try {
      await this.tableAssistanceService.discard(tableId, tableSessionId);
    } catch (error) {
      this.logger.warn(
        `No se pudo descartar el aviso del comensal: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
