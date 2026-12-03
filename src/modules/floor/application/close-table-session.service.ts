import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  OrderStatus,
  type Prisma,
  Role,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  CloseTableSessionDto,
  TableSessionResponseDto,
} from '../presentation/http/dto/floor.dto';
import { allocateBillNumber } from '../../billing/application/allocate-bill-number';
import { lockBill } from '../../billing/application/lock-bill';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import {
  ORDERS_NOT_DELIVERED_CODE,
  findLiveSessionOrders,
  kitchenItemNames,
  ordersInKitchen,
  settleLiveSessionOrders,
} from './settle-session-orders';

const FORCE_CLOSE_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

async function finalBillStatus(
  tx: Prisma.TransactionClient,
  tableSessionId: string,
  bill: { status: BillStatus; totalAmount: Prisma.Decimal } | null,
): Promise<BillStatus> {
  if (bill?.status !== BillStatus.OPEN || !bill.totalAmount.isZero()) {
    return BillStatus.PAID;
  }

  const keptOrders = await tx.order.count({
    where: { tableSessionId, status: { not: OrderStatus.CANCELLED } },
  });

  return keptOrders === 0 ? BillStatus.VOID : BillStatus.PAID;
}

@Injectable()
export class CloseTableSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableSessionId: string,
    dto: CloseTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    const existingSession = await this.prisma.tableSession.findUnique({
      where: {
        id: tableSessionId,
      },
      include: {
        bill: true,
      },
    });

    if (!existingSession) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    if (!ACTIVE_TABLE_SESSION_STATUSES.includes(existingSession.status)) {
      throw new BadRequestException(
        'La sesion indicada no esta activa y no puede cerrarse manualmente.',
      );
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      existingSession.branchId,
      [Role.ADMIN, Role.SUPERVISOR, Role.WAITER, Role.CASHIER],
    );

    if (
      dto.force &&
      !context.roles.some((role) => FORCE_CLOSE_ROLES.includes(role))
    ) {
      throw new ForbiddenException(
        'Solo caja, supervisor o admin puede cerrar una mesa con órdenes sin entregar.',
      );
    }

    const normalizedCloseReason = this.normalizeCloseReason(dto.closeReason);

    const closedSession = await mapBillLockConflict(
      this.prisma.$transaction(async (tx) => {
        const billId =
          existingSession.bill?.id ??
          (
            await tx.bill.create({
              data: {
                tableSessionId: existingSession.id,
                branchId: existingSession.branchId,
                number: await allocateBillNumber(tx, existingSession.branchId),
                status: BillStatus.OPEN,
              },
            })
          ).id;

        await lockBill(tx, billId);

        const current = await tx.tableSession.findUniqueOrThrow({
          where: { id: existingSession.id },
          select: {
            status: true,
            bill: {
              select: {
                status: true,
                totalAmount: true,
                remainingAmount: true,
              },
            },
          },
        });

        if (!ACTIVE_TABLE_SESSION_STATUSES.includes(current.status)) {
          throw new ConflictException({
            message: 'La mesa ya fue cerrada o marcada como abandonada.',
            code: 'TABLE_SESSION_NOT_ACTIVE',
          });
        }

        if (current.bill?.remainingAmount.gt(0)) {
          throw new BadRequestException(
            'No se puede cerrar la mesa porque la cuenta aún tiene saldo pendiente.',
          );
        }

        const liveOrders = await findLiveSessionOrders(tx, existingSession.id);

        if (ordersInKitchen(liveOrders).length > 0 && !dto.force) {
          throw new ConflictException({
            message:
              'Hay órdenes sin entregar en cocina. Confirma para cerrar la mesa igual.',
            code: ORDERS_NOT_DELIVERED_CODE,
            items: kitchenItemNames(liveOrders),
            orderCount: ordersInKitchen(liveOrders).length,
          });
        }

        await settleLiveSessionOrders(tx, liveOrders, {
          cancelNotStarted: false,
          reason: normalizedCloseReason,
          actorStaffUserId: context.staffUserId,
        });

        const closedAt = new Date();

        const updatedSession = await tx.tableSession.update({
          where: {
            id: existingSession.id,
          },
          data: {
            status: TableSessionStatus.CLOSED,
            closedByStaffUserId: context.staffUserId,
            closeReason: normalizedCloseReason,
            closedAt,
          },
        });

        if (!existingSession.isCounter) {
          await tx.table.update({
            where: {
              id: existingSession.tableId,
            },
            data: {
              status: TableStatus.AVAILABLE,
            },
          });
        }

        await tx.bill.update({
          where: {
            id: billId,
          },
          data: {
            status: await finalBillStatus(tx, existingSession.id, current.bill),
            resolvedByStaffUserId: context.staffUserId,
            closeReason: normalizedCloseReason,
            closedAt,
          },
        });

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: existingSession.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: highestRole(context.roles),
          action: 'TABLE_SESSION_CLOSED',
          entityType: 'TableSession',
          entityId: existingSession.id,
          before: {
            status: existingSession.status,
            billId,
            isCounter: existingSession.isCounter,
          },
          after: { status: TableSessionStatus.CLOSED },
          reason: normalizedCloseReason,
        });

        return updatedSession;
      }),
    );

    return {
      tableSessionId: closedSession.id,
      tableId: closedSession.tableId,
      branchId: closedSession.branchId,
      status: closedSession.status,
      openedBySource: closedSession.openedBySource,
      openedAt: closedSession.openedAt.toISOString(),
      closeReason: closedSession.closeReason,
      closedAt: closedSession.closedAt?.toISOString() ?? null,
      assignedStaffUserId: closedSession.assignedStaffUserId,
      guestCount: closedSession.guestCount,
    };
  }

  private normalizeCloseReason(value?: string): string | null {
    if (!value) {
      return null;
    }

    const normalizedValue = value.trim();

    return normalizedValue.length > 0 ? normalizedValue : null;
  }
}
