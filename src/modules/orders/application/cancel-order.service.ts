import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OrderItemStatus,
  OrderStatus,
  Role,
  StationTicketStatus,
} from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import {
  AuditService,
  type AuditRecordInput,
} from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import {
  IN_PRODUCTION_ORDER_STATUSES,
  PRE_PRODUCTION_ORDER_STATUSES,
  QUEUED_NOT_STARTED_ORDER_STATUSES,
} from '../domain/order-status-groups';
import {
  ORDER_CANCELLED_EVENT,
  type OrderCancelledEvent,
} from '../domain/order-events';
import { cancelOrderInTx, refundRequiredBody } from './cancel-order-in-tx';
import {
  ORDER_INCLUDE,
  mapOrder,
  type OrderWithRelations,
} from './order-mapper';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  CancelOrderDto,
  OrderResponseDto,
} from '../presentation/http/dto/orders.dto';

const CANCEL_ORDER_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

type CancelAudit = Pick<
  AuditRecordInput,
  | 'restaurantId'
  | 'branchId'
  | 'actorStaffUserId'
  | 'actorRole'
  | 'before'
  | 'reason'
>;

export { REFUND_REQUIRED_CODE, refundRequiredBody } from './cancel-order-in-tx';

@Injectable()
export class CancelOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly eventEmitter: EventEmitter2,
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
      include: ORDER_INCLUDE,
    });

    if (!order) {
      throw new NotFoundException({
        message: 'La orden indicada no existe.',
        code: 'ORDER_NOT_FOUND',
      });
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
    const audit = {
      restaurantId: context.restaurantId,
      branchId: order.branchId,
      actorStaffUserId: context.staffUserId,
      actorRole: highestRole(context.roles),
      before: { status: order.status, billId: order.billId },
      reason,
    };

    const isQueuedNotStarted = QUEUED_NOT_STARTED_ORDER_STATUSES.includes(
      order.status,
    );
    const isInProduction = IN_PRODUCTION_ORDER_STATUSES.includes(order.status);

    let kitchenCancelled = false;

    if (PRE_PRODUCTION_ORDER_STATUSES.includes(order.status)) {
      await this.cancelPreProductionOrder(
        order.id,
        order.billId,
        reason,
        audit,
      );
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
        this.prisma.$transaction(async (tx) => {
          await cancelOrderInTx(tx, order, reason, context.staffUserId);
          await this.recordCancellation(tx, order.id, audit);
        }),
      );
      kitchenCancelled = true;
    } else {
      throw new ConflictException(
        'La orden indicada ya fue entregada o cancelada.',
      );
    }

    const cancelled: OrderCancelledEvent = {
      orderId: order.id,
      branchId: order.branchId,
    };
    this.eventEmitter.emit(ORDER_CANCELLED_EVENT, cancelled);

    return mapOrder(this.asCancelled(order, reason, kitchenCancelled));
  }

  private asCancelled(
    order: OrderWithRelations,
    reason: string | null,
    kitchenCancelled: boolean,
  ): OrderWithRelations {
    return {
      ...order,
      status: OrderStatus.CANCELLED,
      notes: reason ?? order.notes,
      orderItems: order.orderItems.map((item) => ({
        ...item,
        status: OrderItemStatus.CANCELLED,
      })),
      stationTickets: kitchenCancelled
        ? order.stationTickets.map((ticket) => ({
            ...ticket,
            status: StationTicketStatus.CANCELLED,
          }))
        : order.stationTickets,
    };
  }

  private async cancelPreProductionOrder(
    orderId: string,
    billId: string,
    reason: string | null,
    audit: CancelAudit,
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

      await this.recordCancellation(tx, orderId, audit);
    });
  }

  private recordCancellation(
    tx: Prisma.TransactionClient,
    orderId: string,
    audit: CancelAudit,
  ): Promise<void> {
    return this.auditService.record(tx, {
      ...audit,
      action: 'ORDER_CANCELLED',
      entityType: 'Order',
      entityId: orderId,
      after: { status: OrderStatus.CANCELLED },
    });
  }
}
