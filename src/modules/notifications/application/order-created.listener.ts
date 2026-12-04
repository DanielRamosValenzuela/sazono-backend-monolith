import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PreparationStationType, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  ORDER_CREATED_EVENT,
  type OrderCreatedEvent,
} from '../../orders/domain/order-events';
import {
  orderCreated,
  orderCreatedGeneric,
  type PushLocale,
  type PushText,
} from '../domain/push-text';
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
      const { roles, text } = await this.describe(event.orderId);

      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        roles,
        (locale) => ({
          ...text(locale),
          data: { orderId: event.orderId, type: ORDER_CREATED_EVENT },
        }),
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
  ): Promise<{ roles: Role[]; text: (locale: PushLocale) => PushText }> {
    const generic = (locale: PushLocale) => orderCreatedGeneric(locale);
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
      return { roles: ALL_PRODUCTION_ROLES, text: generic };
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

    return {
      roles: [...roles],
      text: (locale) =>
        orderCreated(locale, {
          label,
          itemCount,
          stationNames: [...stationNames],
        }),
    };
  }
}
