import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  Role,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  assertNoActiveCharge,
  lockBillContext,
} from '../../billing/application/lock-bill-context';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  AbandonTableSessionDto,
  TableSessionResponseDto,
} from '../presentation/http/dto/floor.dto';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import { PAYMENT_DUPLICATE_WINDOW_MS } from '../../payments/application/reserve-payment-attempt';
import {
  findLiveSessionOrders,
  settleLiveSessionOrders,
} from './settle-session-orders';

const ABANDON_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

@Injectable()
export class AbandonTableSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}
  async execute(
    authUser: JwtPayload,
    tableSessionId: string,
    dto: AbandonTableSessionDto,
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
        'La sesion indicada no esta activa y no puede marcarse como abandonada.',
      );
    }

    if (existingSession.bill?.status === BillStatus.PAID) {
      throw new BadRequestException(
        'La cuenta ya fue pagada; no puede marcarse como abandonada. Cierra la mesa.',
      );
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      existingSession.branchId,
      [Role.ADMIN, Role.SUPERVISOR, Role.WAITER, Role.CASHIER],
    );

    if (
      !existingSession.isCounter &&
      !context.roles.some((role) => ABANDON_ROLES.includes(role))
    ) {
      throw new ForbiddenException(
        'Solo caja, supervisor o admin puede marcar el abandono de una mesa.',
      );
    }

    const closeReason = dto.closeReason.trim();

    if (closeReason.length === 0) {
      throw new BadRequestException(
        'Debes indicar un motivo para marcar el abandono o la deuda.',
      );
    }

    const abandonedSession = await mapBillLockConflict(
      this.prisma.$transaction(async (tx) => {
        const bill = existingSession.bill
          ? await lockBillContext(tx, existingSession.bill.id)
          : undefined;

        if (bill) {
          assertNoActiveCharge(bill);

          const pendingAttempt = await tx.paymentAttempt.findFirst({
            where: {
              billId: bill.id,
              status: PaymentAttemptStatus.PENDING,
              createdAt: {
                gte: new Date(Date.now() - PAYMENT_DUPLICATE_WINDOW_MS),
              },
            },
            select: { id: true },
          });

          if (pendingAttempt) {
            throw new ConflictException({
              message:
                'Hay un pago en curso sobre esta cuenta. Espera unos segundos e inténtalo de nuevo.',
              code: 'PAYMENT_IN_PROGRESS',
            });
          }
        }

        const current = await tx.tableSession.findUniqueOrThrow({
          where: { id: existingSession.id },
          select: { status: true, bill: { select: { status: true } } },
        });

        if (!ACTIVE_TABLE_SESSION_STATUSES.includes(current.status)) {
          throw new ConflictException({
            message: 'La mesa ya fue cerrada o marcada como abandonada.',
            code: 'TABLE_SESSION_NOT_ACTIVE',
          });
        }

        if (current.bill?.status === BillStatus.PAID) {
          throw new BadRequestException(
            'La cuenta ya fue pagada; no puede marcarse como abandonada. Cierra la mesa.',
          );
        }

        await settleLiveSessionOrders(
          tx,
          await findLiveSessionOrders(tx, existingSession.id),
          {
            cancelNotStarted: true,
            reason: closeReason,
            actorStaffUserId: context.staffUserId,
            bill,
          },
        );

        const closedAt = new Date();

        const updatedSession = await tx.tableSession.update({
          where: {
            id: existingSession.id,
          },
          data: {
            status: TableSessionStatus.ABANDONED,
            closedByStaffUserId: context.staffUserId,
            closeReason,
            closedAt,
          },
        });

        if (existingSession.bill) {
          await tx.bill.update({
            where: {
              id: existingSession.bill.id,
            },
            data: {
              status: BillStatus.ABANDONED,
              resolvedByStaffUserId: context.staffUserId,
              closeReason,
              closedAt,
            },
          });
        }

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

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: existingSession.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: highestRole(context.roles),
          action: 'TABLE_SESSION_ABANDONED',
          entityType: 'TableSession',
          entityId: existingSession.id,
          before: {
            status: existingSession.status,
            billId: existingSession.bill?.id ?? null,
            billStatus: existingSession.bill?.status ?? null,
            remainingAmount:
              existingSession.bill?.remainingAmount.toString() ?? null,
            isCounter: existingSession.isCounter,
          },
          after: { status: TableSessionStatus.ABANDONED },
          reason: closeReason,
        });

        return updatedSession;
      }),
    );

    return {
      tableSessionId: abandonedSession.id,
      tableId: abandonedSession.tableId,
      branchId: abandonedSession.branchId,
      status: abandonedSession.status,
      openedBySource: abandonedSession.openedBySource,
      openedAt: abandonedSession.openedAt.toISOString(),
      closeReason: abandonedSession.closeReason,
      closedAt: abandonedSession.closedAt?.toISOString() ?? null,
      assignedStaffUserId: abandonedSession.assignedStaffUserId,
      guestCount: abandonedSession.guestCount,
    };
  }
}
