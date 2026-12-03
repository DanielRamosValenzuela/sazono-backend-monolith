import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PreparationStationType, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  ORDER_CREATED_EVENT,
  type OrderCreatedEvent,
} from '../../orders/domain/order-events';
import { PushNotificationService } from './push-notification.service';

const ROLES_BY_STATION_TYPE: Record<PreparationStationType, Role[]> = {
  [PreparationStationType.KITCHEN]: [Role.KITCHEN],
  [PreparationStationType.BAR]: [Role.BAR],
  [PreparationStationType.DESSERT]: [Role.KITCHEN, Role.BAR],
  [PreparationStationType.COFFEE]: [Role.KITCHEN, Role.BAR],
  [PreparationStationType.OTHER]: [Role.KITCHEN, Role.BAR],
};
const ALL_PRODUCTION_ROLES: Role[] = [Role.KITCHEN, Role.BAR];

@Injectable()
export class OrderCreatedListener {
  private readonly logger = new Logger(OrderCreatedListener.name);

  constructor(
    private readonly pushNotificationService: PushNotificationService,
    private readonly prisma: PrismaService,
  ) {}

  @OnEvent(ORDER_CREATED_EVENT)
  async handle(event: OrderCreatedEvent): Promise<void> {
    try {
      const { roles, body } = await this.describe(event.orderId);

      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        roles,
        {
          title: 'Nueva orden',
          body,
          data: { orderId: event.orderId, type: ORDER_CREATED_EVENT },
        },
      );
    } catch (error) {
      this.logger.error(
        `No se pudo notificar la orden ${event.orderId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async describe(
    orderId: string,
  ): Promise<{ roles: Role[]; body: string }> {
    const genericBody = 'Hay una nueva orden en el salón.';
    const order = await this.prisma.order
      .findUnique({
        where: { id: orderId },
        select: {
          tableSession: {
            select: {
              isCounter: true,
              ticketNumber: true,
              customerLabel: true,
              table: { select: { code: true } },
            },
          },
          stationTickets: {
            select: {
              preparationStation: { select: { name: true, stationType: true } },
              stationTicketItems: { select: { quantity: true } },
            },
          },
        },
      })
      .catch(() => null);

    if (!order || order.stationTickets.length === 0) {
      return { roles: ALL_PRODUCTION_ROLES, body: genericBody };
    }

    const roles = new Set<Role>();
    const stationNames = new Set<string>();
    let itemCount = 0;

    for (const ticket of order.stationTickets) {
      ROLES_BY_STATION_TYPE[ticket.preparationStation.stationType].forEach(
        (role) => roles.add(role),
      );
      stationNames.add(ticket.preparationStation.name);

      for (const item of ticket.stationTicketItems) {
        itemCount += item.quantity;
      }
    }

    const { tableSession } = order;
    const label = tableSession.isCounter
      ? [`#${tableSession.ticketNumber}`, tableSession.customerLabel]
          .filter(Boolean)
          .join(' ')
      : tableSession.table.code;
    const items = `${itemCount} ${itemCount === 1 ? 'ítem' : 'ítems'}`;

    return {
      roles: [...roles],
      body: `${label}: ${items} para ${[...stationNames].join(', ')}.`,
    };
  }
}
