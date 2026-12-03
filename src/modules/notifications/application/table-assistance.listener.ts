import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';
import {
  TABLE_ASSISTANCE_REQUESTED_EVENT,
  type TableAssistanceRequestedEvent,
} from '../../floor/domain/table-assistance';
import { PushNotificationService } from './push-notification.service';

@Injectable()
export class TableAssistanceListener {
  constructor(
    private readonly pushNotificationService: PushNotificationService,
  ) {}

  @OnEvent(TABLE_ASSISTANCE_REQUESTED_EVENT)
  async handle(event: TableAssistanceRequestedEvent): Promise<void> {
    const payload = {
      title: event.type === 'BILL' ? 'Piden la cuenta' : 'Llaman al mesero',
      body:
        event.type === 'BILL'
          ? `${event.tableName}: el comensal pide la cuenta.`
          : `${event.tableName}: el comensal necesita al mesero.`,
      data: {
        type: TABLE_ASSISTANCE_REQUESTED_EVENT,
        tableId: event.tableId,
        assistance: event.type,
      },
    };

    if (event.assignedStaffUserId) {
      await this.pushNotificationService.sendToStaffUsers(
        [event.assignedStaffUserId],
        payload,
      );
      return;
    }

    await this.pushNotificationService.notifyBranchRoles(
      event.branchId,
      [Role.WAITER, Role.CASHIER],
      payload,
    );
  }
}
