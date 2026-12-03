import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  BillStatus,
  Role,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import { assertNoActiveTerminalCharge } from '../../payments/application/assert-no-active-terminal-charge';
import { cancelUnpaidSessionOrders } from './cancel-unpaid-session-orders';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  AbandonTableSessionDto,
  TableSessionResponseDto,
} from '../presentation/http/dto/floor.dto';

const ABANDON_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

@Injectable()
export class AbandonTableSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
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
      throw new BadRequestException('La sesion indicada no existe.');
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

    const abandonedSession = await this.prisma.$transaction(async (tx) => {
      const closedAt = new Date();

      if (existingSession.bill) {
        await lockBill(tx, existingSession.bill.id);
        await assertNoActiveTerminalCharge(tx, existingSession.bill.id);
      }

      await cancelUnpaidSessionOrders(tx, existingSession.id);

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

      return updatedSession;
    });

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
