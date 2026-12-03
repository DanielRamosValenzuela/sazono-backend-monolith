import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { OrderItemStatus, OrderStatus, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import {
  IN_PRODUCTION_ORDER_STATUSES,
  PRE_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../domain/order-status-groups';
import { cancelOrderInTx, refundRequiredBody } from './cancel-order-in-tx';
import { ORDER_INCLUDE, mapOrder } from './order-mapper';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  CancelOrderDto,
  OrderResponseDto,
} from '../presentation/http/dto/orders.dto';

const CANCEL_ORDER_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

export { REFUND_REQUIRED_CODE, refundRequiredBody } from './cancel-order-in-tx';

@Injectable()
export class CancelOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    orderId: string,
    dto: CancelOrderDto,
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: {
        id: orderId,
      },
      include: {
        orderItems: true,
      },
    });

    if (!order) {
      throw new BadRequestException('La orden indicada no existe.');
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      order.branchId,
      [...CANCEL_ORDER_ROLES, Role.WAITER, Role.KITCHEN, Role.BAR],
    );

    if (!context.roles.some((role) => CANCEL_ORDER_ROLES.includes(role))) {
      throw new ForbiddenException(
        'Solo caja, supervisor o admin puede anular una orden; avisa a caja.',
      );
    }

    const reason = dto.reason?.trim() || null;

    const isQueuedNotStarted = QUEUED_NOT_STARTED_ORDER_STATUSES.includes(
      order.status,
    );
    const isInProduction = IN_PRODUCTION_ORDER_STATUSES.includes(order.status);

    if (PRE_PRODUCTION_ORDER_STATUSES.includes(order.status)) {
      await this.cancelPreProductionOrder(order.id, order.billId, reason);
    } else if (isQueuedNotStarted || isInProduction) {
      if (isInProduction) {
        const isSupervisor =
          context.roles.includes(Role.ADMIN) ||
          context.roles.includes(Role.SUPERVISOR);

        if (!isSupervisor) {
          throw new ForbiddenException(
            'Una orden en produccion solo puede anularla un supervisor o admin.',
          );
        }
      }

      await mapBillLockConflict(
        this.prisma.$transaction((tx) =>
          cancelOrderInTx(tx, order, reason, context.staffUserId),
        ),
      );
    } else {
      throw new ConflictException(
        'La orden indicada ya fue entregada o cancelada.',
      );
    }

    const cancelledOrder = await this.prisma.order.findUniqueOrThrow({
      where: {
        id: order.id,
      },
      include: ORDER_INCLUDE,
    });

    return mapOrder(cancelledOrder);
  }

  private async cancelPreProductionOrder(
    orderId: string,
    billId: string,
    reason: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: orderId,
          status: { in: PRE_PRODUCTION_ORDER_STATUSES },
        },
        data: {
          status: OrderStatus.CANCELLED,
          ...(reason ? { notes: reason } : {}),
        },
      });

      if (claim.count === 0) {
        const current = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          select: { status: true },
        });

        throw new ConflictException(
          [
            ...QUEUED_NOT_STARTED_ORDER_STATUSES,
            ...IN_PRODUCTION_ORDER_STATUSES,
          ].includes(current.status)
            ? refundRequiredBody(billId)
            : 'La orden indicada ya fue entregada o cancelada.',
        );
      }

      await tx.orderItem.updateMany({
        where: {
          orderId,
        },
        data: {
          status: OrderItemStatus.CANCELLED,
        },
      });
    });
  }
}
