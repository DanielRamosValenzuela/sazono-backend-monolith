import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  STATION_TICKET_READY_EVENT,
  type StationTicketReadyEvent,
} from '../../kitchen/domain/station-ticket-events';
import { PushNotificationService } from './push-notification.service';

@Injectable()
export class StationTicketReadyListener {
  private readonly logger = new Logger(StationTicketReadyListener.name);

  constructor(
    private readonly pushNotificationService: PushNotificationService,
    private readonly prisma: PrismaService,
  ) {}

  private buildBody(event: StationTicketReadyEvent): string {
    if (event.partial && event.stationName) {
      return event.label
        ? `${event.label}: ${event.stationName} listo para servir.`
        : `${event.stationName} listo para servir.`;
    }

    return event.label
      ? `${event.label}: tu pedido está listo para servir.`
      : 'Tu pedido está listo para servir.';
  }

  @OnEvent(STATION_TICKET_READY_EVENT)
  async handle(event: StationTicketReadyEvent): Promise<void> {
    try {
      await this.notify(event);
    } catch (error) {
      this.logger.error(
        `No se pudo notificar la orden lista ${event.orderId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notify(event: StationTicketReadyEvent): Promise<void> {
    const payload = {
      title: 'Pedido listo',
      body: this.buildBody(event),
      data: { orderId: event.orderId, type: STATION_TICKET_READY_EVENT },
    };

    if (event.isCounter && event.branchId) {
      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        [Role.WAITER, Role.CASHIER],
        payload,
        event.openedByStaffUserId ? [event.openedByStaffUserId] : [],
      );
      return;
    }

    const recipients = new Set<string>();

    if (event.createdByStaffUserId) {
      recipients.add(event.createdByStaffUserId);
    }

    if (event.openedByStaffUserId) {
      recipients.add(event.openedByStaffUserId);
    }

    if (
      event.assignedStaffUserId &&
      !recipients.has(event.assignedStaffUserId) &&
      (await this.isTableAssignmentEnabled(event.branchId))
    ) {
      recipients.add(event.assignedStaffUserId);
    }

    if (recipients.size > 0) {
      await this.pushNotificationService.sendToStaffUsers(
        [...recipients],
        payload,
      );
      return;
    }

    if (event.branchId) {
      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        [Role.WAITER],
        payload,
      );
    }
  }

  private async isTableAssignmentEnabled(
    branchId: string | undefined,
  ): Promise<boolean> {
    if (!branchId) {
      return false;
    }

    const settings = await this.prisma.branchSettings.findUnique({
      where: { branchId },
      select: { tableAssignmentEnabled: true },
    });

    return settings?.tableAssignmentEnabled ?? false;
  }
}
