import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';
import {
  STATION_TICKET_REPORTED_EVENT,
  type StationTicketReportedEvent,
} from '../../kitchen/domain/station-ticket-events';
import { ticketReported } from '../domain/push-text';
import { PushNotificationService } from './push-notification.service';

@Injectable()
export class StationTicketReportedListener {
  private readonly logger = new Logger(StationTicketReportedListener.name);

  constructor(
    private readonly pushNotificationService: PushNotificationService,
  ) {}

  @OnEvent(STATION_TICKET_REPORTED_EVENT)
  async handle(event: StationTicketReportedEvent): Promise<void> {
    try {
      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        [Role.ADMIN, Role.SUPERVISOR],
        (locale) => ({
          ...ticketReported(locale, {
            label: event.label,
            stationName: event.stationName,
            reason: event.reason,
          }),
          data: {
            orderId: event.orderId,
            stationTicketId: event.stationTicketId,
            type: STATION_TICKET_REPORTED_EVENT,
          },
        }),
      );
    } catch (error) {
      this.logger.error(
        `No se pudo avisar del ticket reportado ${event.stationTicketId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
