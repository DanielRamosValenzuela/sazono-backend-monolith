import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  Role,
  StationTicketStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { lockBill } from '../../billing/application/lock-bill';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import { ORDER_INCLUDE, mapOrder } from './order-mapper';
import {
  refundRequiredBody,
  voidOrderItemsFromBill,
} from './void-order-items-from-bill';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  CancelOrderDto,
  OrderResponseDto,
} from '../presentation/http/dto/orders.dto';
const PRE_PRODUCTION_STATUSES: OrderStatus[] = [
  OrderStatus.DRAFT,
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

const QUEUED_NOT_STARTED_STATUSES: OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.ROUTED,
];

const IN_PRODUCTION_STATUSES: OrderStatus[] = [
  OrderStatus.IN_PREPARATION,
  OrderStatus.PARTIALLY_READY,
  OrderStatus.READY,
];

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
      [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER],
    );

    const reason = dto.reason?.trim() || null;

    const isQueuedNotStarted = QUEUED_NOT_STARTED_STATUSES.includes(
      order.status,
    );
    const isInProduction = IN_PRODUCTION_STATUSES.includes(order.status);

    if (PRE_PRODUCTION_STATUSES.includes(order.status)) {
      await this.cancelPreProductionOrder(order.id, reason);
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

      if (order.paymentPolicy === PaymentPolicy.PREPAID) {
        throw new ConflictException(refundRequiredBody(order.billId));
      }

      await this.cancelInProductionOrder(order, reason, context.staffUserId);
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
    reason: string | null,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.order.update({
        where: {
          id: orderId,
        },
        data: {
          status: OrderStatus.CANCELLED,
          ...(reason ? { notes: reason } : {}),
        },
      }),
      this.prisma.orderItem.updateMany({
        where: {
          orderId,
        },
        data: {
          status: OrderItemStatus.CANCELLED,
        },
      }),
    ]);
  }
  private async cancelInProductionOrder(
    order: {
      id: string;
      billId: string;
      orderItems: Array<{ id: string }>;
    },
    reason: string | null,
    actorStaffUserId: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockBill(tx, order.billId);

      const orderItemIds = order.orderItems.map((item) => item.id);

      await voidOrderItemsFromBill(tx, order.billId, orderItemIds);

      await voidStationTicketPrint(
        tx,
        { orderId: order.id },
        { reason, actorStaffUserId },
      );

      await tx.stationTicket.updateMany({
        where: {
          orderId: order.id,
          status: {
            not: StationTicketStatus.CANCELLED,
          },
        },
        data: {
          status: StationTicketStatus.CANCELLED,
        },
      });

      await tx.stationTicketItem.updateMany({
        where: {
          orderItemId: {
            in: orderItemIds,
          },
        },
        data: {
          status: OrderItemStatus.CANCELLED,
        },
      });

      await tx.orderItem.updateMany({
        where: {
          orderId: order.id,
        },
        data: {
          status: OrderItemStatus.CANCELLED,
        },
      });

      await tx.order.update({
        where: {
          id: order.id,
        },
        data: {
          status: OrderStatus.CANCELLED,
          ...(reason ? { notes: reason } : {}),
        },
      });
    });
  }
}
