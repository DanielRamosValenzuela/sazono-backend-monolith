import { Injectable } from '@nestjs/common';
import { OrderItemStatus, OrderStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import {
  AUTO_DELIVER_SWEEP_BATCH_SIZE,
  ORDER_AUTO_DELIVERED_AUDIT_ACTION,
  isAutoDeliveryDue,
} from '../domain/auto-delivery';

@Injectable()
export class AutoDeliverReadyOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async execute(now: Date = new Date()): Promise<number> {
    const readyOrders = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.READY,
        tableSession: {
          isCounter: false,
          status: { in: ACTIVE_TABLE_SESSION_STATUSES },
        },
        branch: { settings: { autoDeliverAfterMinutes: { not: null } } },
      },
      select: {
        id: true,
        branchId: true,
        branch: {
          select: {
            restaurantId: true,
            settings: { select: { autoDeliverAfterMinutes: true } },
          },
        },
        stationTickets: { select: { completedAt: true } },
      },
    });

    const due = readyOrders
      .filter((order) =>
        isAutoDeliveryDue({
          isCounter: false,
          autoDeliverAfterMinutes:
            order.branch.settings?.autoDeliverAfterMinutes ?? null,
          tickets: order.stationTickets,
          now: now.getTime(),
        }),
      )
      .slice(0, AUTO_DELIVER_SWEEP_BATCH_SIZE);

    let delivered = 0;

    for (const order of due) {
      const claimed = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id: order.id, status: OrderStatus.READY },
          data: { status: OrderStatus.DELIVERED },
        });

        if (count === 0) {
          return false;
        }

        await tx.orderItem.updateMany({
          where: {
            orderId: order.id,
            status: { not: OrderItemStatus.CANCELLED },
          },
          data: { status: OrderItemStatus.DELIVERED },
        });
        await this.auditService.record(tx, {
          restaurantId: order.branch.restaurantId,
          branchId: order.branchId,
          actorStaffUserId: null,
          actorRole: null,
          action: ORDER_AUTO_DELIVERED_AUDIT_ACTION,
          entityType: 'Order',
          entityId: order.id,
          before: { status: OrderStatus.READY },
          after: { status: OrderStatus.DELIVERED },
          reason: `auto-entrega tras ${order.branch.settings?.autoDeliverAfterMinutes ?? 0} min`,
        });

        return true;
      });

      if (claimed) {
        delivered += 1;
      }
    }

    return delivered;
  }
}
