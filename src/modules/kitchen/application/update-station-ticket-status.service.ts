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
  PaymentPolicy,
  Role,
  StationTicketStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  assertNoActiveCharge,
  type BillContext,
  lockBillContext,
} from '../../billing/application/lock-bill-context';
import {
  voidOrderItemsFromBill,
  type BillTotalsSnapshot,
} from '../../orders/application/void-order-items-from-bill';
import { computeOrderStatusFromTickets } from '../../orders/domain/order-status-from-tickets';
import { canTransitionStationTicket } from '../domain/station-ticket-transitions';
import {
  STATION_TICKET_READY_EVENT,
  STATION_TICKET_STATUS_CHANGED_EVENT,
} from '../domain/station-ticket-events';
import type {
  StationTicketReadyEvent,
  StationTicketStatusChangedEvent,
} from '../domain/station-ticket-events';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { AuditService } from '../../../common/audit/audit.service';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import { isStationTicketReturn } from '../domain/station-ticket-transitions';
import {
  STATION_TICKET_SELECT,
  formatTicketLabel,
  mapStationTicket,
  type StationTicketWithRelations,
} from './station-ticket-mapper';
import { loadTicketPrintStates } from './ticket-print-status';
import type {
  StationTicketResponseDto,
  UpdateStationTicketStatusDto,
} from '../presentation/http/dto/kitchen.dto';

const ORDER_PRODUCTION_STATUSES: OrderStatus[] = [
  OrderStatus.ROUTED,
  OrderStatus.IN_PREPARATION,
  OrderStatus.PARTIALLY_READY,
  OrderStatus.READY,
];

const ORDER_ITEM_STATUS_BY_TICKET_STATUS: Record<
  StationTicketStatus,
  OrderItemStatus
> = {
  [StationTicketStatus.PENDING]: OrderItemStatus.PENDING,
  [StationTicketStatus.IN_PROGRESS]: OrderItemStatus.IN_PREPARATION,
  [StationTicketStatus.READY]: OrderItemStatus.READY,
  [StationTicketStatus.CANCELLED]: OrderItemStatus.CANCELLED,
};

const TICKET_STATUS_LABEL: Record<StationTicketStatus, string> = {
  [StationTicketStatus.PENDING]: 'Pendiente',
  [StationTicketStatus.IN_PROGRESS]: 'En preparación',
  [StationTicketStatus.READY]: 'Listo',
  [StationTicketStatus.CANCELLED]: 'Cancelado',
};

const timestampsFor = (
  status: StationTicketStatus,
  startedAt: Date | null,
  now: Date,
): { startedAt?: Date | null; completedAt?: Date | null } => {
  if (status === StationTicketStatus.PENDING) {
    return { startedAt: null, completedAt: null };
  }

  if (status === StationTicketStatus.IN_PROGRESS) {
    return { startedAt: startedAt ?? now, completedAt: null };
  }

  if (status === StationTicketStatus.READY) {
    return { completedAt: now };
  }

  return {};
};

@Injectable()
export class UpdateStationTicketStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly eventEmitter: EventEmitter2,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    stationTicketId: string,
    dto: UpdateStationTicketStatusDto,
  ): Promise<StationTicketResponseDto> {
    const ticket = await this.prisma.stationTicket.findUnique({
      relationLoadStrategy: 'join',
      where: {
        id: stationTicketId,
      },
      select: STATION_TICKET_SELECT,
    });

    if (!ticket) {
      throw new NotFoundException({
        message: 'El ticket indicado no existe.',
        code: 'STATION_TICKET_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      ticket.branchId,
      [Role.ADMIN, Role.SUPERVISOR, Role.KITCHEN, Role.BAR],
    );

    if (
      dto.status === StationTicketStatus.CANCELLED &&
      !context.roles.includes(Role.ADMIN) &&
      !context.roles.includes(Role.SUPERVISOR)
    ) {
      throw new ForbiddenException(
        'Solo un supervisor o admin puede cancelar un ticket de estacion.',
      );
    }

    if (ticket.status === dto.status) {
      return this.respond(ticket);
    }

    if (!canTransitionStationTicket(ticket.status, dto.status)) {
      throw new ConflictException(
        `No se puede pasar un ticket de ${TICKET_STATUS_LABEL[ticket.status]} a ${TICKET_STATUS_LABEL[dto.status]}.`,
      );
    }

    const isReturn = isStationTicketReturn(ticket.status, dto.status);
    const isCancel = dto.status === StationTicketStatus.CANCELLED;

    if (isReturn && !ORDER_PRODUCTION_STATUSES.includes(ticket.order.status)) {
      throw new ConflictException(
        'El pedido ya fue entregado o cerrado; no se puede devolver el ticket.',
      );
    }

    if (
      isReturn &&
      ticket.stationTicketItems.some(
        (item) => item.status === OrderItemStatus.DELIVERED,
      )
    ) {
      throw new ConflictException(
        'Ese ticket ya fue entregado; no se puede devolver.',
      );
    }

    const actorRole = context.roles.includes(Role.ADMIN)
      ? Role.ADMIN
      : context.roles.includes(Role.SUPERVISOR)
        ? Role.SUPERVISOR
        : context.roles.includes(Role.KITCHEN)
          ? Role.KITCHEN
          : context.roles.includes(Role.BAR)
            ? Role.BAR
            : null;

    const now = new Date();
    const timestamps = timestampsFor(dto.status, ticket.startedAt, now);
    const orderItemStatus = ORDER_ITEM_STATUS_BY_TICKET_STATUS[dto.status];
    const orderItemIds = ticket.stationTicketItems.map(
      (item) => item.orderItemId,
    );
    const touchesBill =
      isCancel && ticket.order.paymentPolicy !== PaymentPolicy.PREPAID;

    let previousOrderStatus = ticket.order.status;
    let finalOrderStatus = ticket.order.status;
    let alreadyApplied = false;

    await this.prisma.$transaction(async (tx) => {
      let bill: BillContext | undefined;

      if (touchesBill) {
        bill = await lockBillContext(tx, ticket.order.billId);
        assertNoActiveCharge(bill);
      }

      const lockedOrder = await tx.order.update({
        where: { id: ticket.orderId },
        data: { updatedAt: now },
        select: { status: true },
      });

      previousOrderStatus = lockedOrder.status;
      finalOrderStatus = lockedOrder.status;

      const { count } = await tx.stationTicket.updateMany({
        where: {
          id: ticket.id,
          status: ticket.status,
        },
        data: {
          status: dto.status,
          ...timestamps,
        },
      });

      if (count === 0) {
        const current = await tx.stationTicket.findUnique({
          where: { id: ticket.id },
          select: { status: true },
        });

        if (current?.status !== dto.status) {
          throw new ConflictException(
            'El ticket cambio de estado mientras tanto.',
          );
        }

        alreadyApplied = true;
        return;
      }

      if (isCancel) {
        await voidStationTicketPrint(
          tx,
          { stationTicketId: ticket.id },
          { reason: null, actorStaffUserId: context.staffUserId },
        );
      }

      await tx.stationTicketItem.updateMany({
        where: {
          stationTicketId: ticket.id,
        },
        data: {
          status: orderItemStatus,
        },
      });

      await tx.orderItem.updateMany({
        where: {
          id: {
            in: orderItemIds,
          },
        },
        data: {
          status: orderItemStatus,
        },
      });

      let billTotals: {
        before: BillTotalsSnapshot;
        after: BillTotalsSnapshot;
      } | null = null;

      if (touchesBill) {
        billTotals = await voidOrderItemsFromBill(
          tx,
          ticket.order.billId,
          orderItemIds,
          { bill },
        );
      }

      if (isReturn || isCancel) {
        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: ticket.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole,
          action: isReturn
            ? 'STATION_TICKET_RETURNED'
            : 'STATION_TICKET_CANCELLED',
          entityType: 'StationTicket',
          entityId: ticket.id,
          before: {
            status: ticket.status,
            ...(billTotals
              ? {
                  billTotalAmount: billTotals.before.totalAmount,
                  billRemainingAmount: billTotals.before.remainingAmount,
                }
              : {}),
          },
          after: {
            status: dto.status,
            ...(billTotals
              ? {
                  billTotalAmount: billTotals.after.totalAmount,
                  billRemainingAmount: billTotals.after.remainingAmount,
                }
              : {}),
            ...(isCancel && !touchesBill ? { refundRequired: true } : {}),
          },
        });
      }

      if (ORDER_PRODUCTION_STATUSES.includes(lockedOrder.status)) {
        const orderTickets = await tx.stationTicket.findMany({
          where: {
            orderId: ticket.orderId,
          },
          select: {
            status: true,
          },
        });

        let nextOrderStatus = computeOrderStatusFromTickets(
          orderTickets.map((orderTicket) => orderTicket.status),
        );

        if (isCancel && nextOrderStatus === OrderStatus.READY) {
          const undelivered = await tx.orderItem.count({
            where: {
              orderId: ticket.orderId,
              status: {
                notIn: [OrderItemStatus.DELIVERED, OrderItemStatus.CANCELLED],
              },
            },
          });

          if (undelivered === 0) {
            nextOrderStatus = OrderStatus.DELIVERED;
          }
        }

        if (nextOrderStatus) {
          finalOrderStatus = nextOrderStatus;
        }

        if (nextOrderStatus && nextOrderStatus !== lockedOrder.status) {
          await tx.order.update({
            where: {
              id: ticket.orderId,
            },
            data: {
              status: nextOrderStatus,
            },
          });
        }
      }
    });

    if (alreadyApplied) {
      const current = await this.prisma.stationTicket.findUniqueOrThrow({
        relationLoadStrategy: 'join',
        where: { id: ticket.id },
        select: STATION_TICKET_SELECT,
      });

      return this.respond(current);
    }

    const updatedTicket: StationTicketWithRelations = {
      ...ticket,
      ...timestamps,
      status: dto.status,
      order: { ...ticket.order, status: finalOrderStatus },
      stationTicketItems: ticket.stationTicketItems.map((item) => ({
        ...item,
        status: orderItemStatus,
      })),
    };

    const statusChanged: StationTicketStatusChangedEvent = {
      branchId: ticket.branchId,
      stationTicketId: ticket.id,
      orderId: ticket.orderId,
      status: dto.status,
      previousStatus: ticket.status,
    };
    this.eventEmitter.emit(STATION_TICKET_STATUS_CHANGED_EVENT, statusChanged);

    await this.emitReadyEvent(
      updatedTicket,
      dto.status,
      previousOrderStatus,
      finalOrderStatus,
    );

    return this.respond(updatedTicket);
  }

  private async respond(
    ticket: StationTicketWithRelations,
  ): Promise<StationTicketResponseDto> {
    const states = await loadTicketPrintStates(this.prisma, [ticket]);

    return mapStationTicket(ticket, states.get(ticket.id));
  }

  private async emitReadyEvent(
    ticket: StationTicketWithRelations,
    status: StationTicketStatus,
    previousOrderStatus: OrderStatus,
    finalOrderStatus: OrderStatus,
  ): Promise<void> {
    const isTicketReady = status === StationTicketStatus.READY;
    const isOrderReady = finalOrderStatus === OrderStatus.READY;
    const { tableSession } = ticket.order;

    const base: StationTicketReadyEvent = {
      orderId: ticket.orderId,
      createdByStaffUserId: ticket.order.createdByStaffUserId,
      branchId: ticket.branchId,
      label: formatTicketLabel(tableSession),
      isCounter: tableSession.isCounter,
      openedByStaffUserId: tableSession.openedByStaffUserId,
      assignedStaffUserId: tableSession.assignedStaffUserId,
    };

    if (
      isOrderReady &&
      (isTicketReady || previousOrderStatus !== OrderStatus.READY)
    ) {
      this.eventEmitter.emit(STATION_TICKET_READY_EVENT, base);
      return;
    }

    if (
      isTicketReady &&
      !isOrderReady &&
      (await this.isPartialDeliveryEnabled(ticket.branchId))
    ) {
      this.eventEmitter.emit(STATION_TICKET_READY_EVENT, {
        ...base,
        stationName: ticket.preparationStation.name,
        partial: true,
      });
    }
  }

  private async isPartialDeliveryEnabled(branchId: string): Promise<boolean> {
    const settings = await this.prisma.branchSettings.findUnique({
      where: { branchId },
      select: { partialDeliveryEnabled: true },
    });

    return settings?.partialDeliveryEnabled ?? true;
  }
}
