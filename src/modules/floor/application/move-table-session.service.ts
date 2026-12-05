import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type TableSession, TableStatus } from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { retargetStationTicketPrints } from '../../printing/application/retarget-station-ticket-print';
import { formatPlaceLabel } from '../../printing/domain/receipt-builder';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import type {
  MoveTableSessionDto,
  MoveTableSessionResponseDto,
} from '../presentation/http/dto/floor.dto';
import {
  findLiveSessionOrders,
  ordersInKitchen,
} from './settle-session-orders';
import { TableAssistanceService } from './table-assistance.service';
import {
  MOVE_TABLE_ROLES,
  assertMoveTarget,
  assertNoPendingQrPayment,
  assertTargetEnabled,
  assertTransferableSession,
  tableOccupiedError,
  tableSessionNotActiveError,
  tableSessionTableChangedError,
} from './table-transfer-guards';

const toResponse = (
  session: TableSession,
  previousTableId: string,
  moved: boolean,
): MoveTableSessionResponseDto => ({
  tableSessionId: session.id,
  tableId: session.tableId,
  branchId: session.branchId,
  status: session.status,
  openedBySource: session.openedBySource,
  openedAt: session.openedAt.toISOString(),
  closeReason: session.closeReason,
  closedAt: session.closedAt?.toISOString() ?? null,
  assignedStaffUserId: session.assignedStaffUserId,
  guestCount: session.guestCount,
  previousTableId,
  moved,
});

@Injectable()
export class MoveTableSessionService {
  private readonly logger = new Logger(MoveTableSessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly tableAssistanceService: TableAssistanceService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableSessionId: string,
    dto: MoveTableSessionDto,
  ): Promise<MoveTableSessionResponseDto> {
    const session = await this.prisma.tableSession.findUnique({
      where: { id: tableSessionId },
      include: {
        bill: { select: { id: true, status: true } },
        table: { select: { code: true } },
      },
      relationLoadStrategy: 'join',
    });

    if (!session) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      session.branchId,
      MOVE_TABLE_ROLES,
    );

    assertTransferableSession(session);

    const target = assertMoveTarget(
      await this.prisma.table.findFirst({
        where: { id: dto.targetTableId, branchId: session.branchId },
        select: {
          id: true,
          code: true,
          status: true,
          isVirtual: true,
          tableSessions: {
            where: { status: { in: ACTIVE_TABLE_SESSION_STATUSES } },
            select: { id: true },
            take: 1,
          },
        },
      }),
    );

    if (session.tableId === target.id) {
      return toResponse(session, session.tableId, false);
    }

    if (dto.expectedTableId && dto.expectedTableId !== session.tableId) {
      throw tableSessionTableChangedError(session.tableId);
    }

    if (target.tableSessions.some((active) => active.id !== session.id)) {
      throw tableOccupiedError();
    }

    const toLabel = formatPlaceLabel(false, null, target.code);

    let outcome: {
      session: TableSession;
      moved: boolean;
      fromTableId: string;
    };

    try {
      outcome = await mapBillLockConflict(
        this.prisma.$transaction(async (tx) => {
          if (session.bill) {
            await lockBill(tx, session.bill.id);
          }

          const current = await tx.tableSession.findUniqueOrThrow({
            where: { id: session.id },
            include: { table: { select: { code: true } } },
          });

          if (!ACTIVE_TABLE_SESSION_STATUSES.includes(current.status)) {
            throw tableSessionNotActiveError();
          }

          if (current.tableId === target.id) {
            return {
              session: current,
              moved: false,
              fromTableId: current.tableId,
            };
          }

          if (dto.expectedTableId && dto.expectedTableId !== current.tableId) {
            throw tableSessionTableChangedError(current.tableId);
          }

          await assertNoPendingQrPayment(tx, session.id);

          assertTargetEnabled(
            await tx.table.findUniqueOrThrow({
              where: { id: target.id },
              select: { status: true },
            }),
          );

          const updated = await tx.tableSession.update({
            where: { id: session.id },
            data: { tableId: target.id },
          });

          const statusByTable = [
            { id: current.tableId, status: TableStatus.AVAILABLE },
            { id: target.id, status: TableStatus.OCCUPIED },
          ].sort((a, b) => a.id.localeCompare(b.id));

          for (const { id, status } of statusByTable) {
            await tx.table.update({ where: { id }, data: { status } });
          }

          const orderIds = ordersInKitchen(
            await findLiveSessionOrders(tx, session.id),
          ).map((order) => order.id);

          await retargetStationTicketPrints(tx, {
            orderIds,
            fromLabel: formatPlaceLabel(false, null, current.table.code),
            toLabel,
            actorStaffUserId: context.staffUserId,
          });

          await this.auditService.record(tx, {
            restaurantId: context.restaurantId,
            branchId: session.branchId,
            actorStaffUserId: context.staffUserId,
            actorRole: highestRole(context.roles),
            action: 'TABLE_SESSION_MOVED',
            entityType: 'TableSession',
            entityId: session.id,
            before: {
              tableId: current.tableId,
              tableCode: current.table.code,
              billId: session.bill?.id ?? null,
            },
            after: { tableId: target.id, tableCode: target.code },
          });

          return {
            session: updated,
            moved: true,
            fromTableId: current.tableId,
          };
        }),
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw tableOccupiedError();
      }

      throw error;
    }

    if (outcome.moved) {
      await this.relocateAssistance(outcome.fromTableId, target.id, session.id);
    }

    return toResponse(
      outcome.session,
      outcome.moved ? outcome.fromTableId : outcome.session.tableId,
      outcome.moved,
    );
  }

  private async relocateAssistance(
    fromTableId: string,
    toTableId: string,
    tableSessionId: string,
  ): Promise<void> {
    try {
      await this.tableAssistanceService.relocate(
        fromTableId,
        toTableId,
        tableSessionId,
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo reubicar el aviso del comensal: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
