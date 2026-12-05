import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  STAFF_ALERT_CREATED_EVENT,
  STAFF_ROLE_LABEL_ES,
  type StaffAlertCreatedEvent,
} from '../domain/staff-alert-events';
import { PushNotificationService } from './push-notification.service';

@Injectable()
export class StaffAlertPushListener {
  private readonly logger = new Logger(StaffAlertPushListener.name);

  constructor(
    private readonly pushNotificationService: PushNotificationService,
  ) {}

  @OnEvent(STAFF_ALERT_CREATED_EVENT)
  async handle(event: StaffAlertCreatedEvent): Promise<void> {
    try {
      await this.pushNotificationService.notifyBranchRoles(
        event.branchId,
        event.targetRoles,
        {
          title: `Aviso de ${event.senderName} (${STAFF_ROLE_LABEL_ES[event.senderRole]})`,
          body: event.message,
          data: {
            type: STAFF_ALERT_CREATED_EVENT,
            alertId: event.alertId,
            branchId: event.branchId,
          },
        },
        [],
        [event.senderStaffUserId],
      );
    } catch (error) {
      this.logger.error(
        `No se pudo enviar el push del aviso ${event.alertId}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
