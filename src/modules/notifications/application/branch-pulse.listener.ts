import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  STATION_TICKET_REPORTED_EVENT,
  STATION_TICKET_STATUS_CHANGED_EVENT,
  type StationTicketReportedEvent,
  type StationTicketStatusChangedEvent,
} from '../../kitchen/domain/station-ticket-events';
import {
  ORDER_CANCELLED_EVENT,
  ORDER_CREATED_EVENT,
  type OrderCancelledEvent,
  type OrderCreatedEvent,
} from '../../orders/domain/order-events';
import {
  TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT,
  TABLE_ASSISTANCE_REQUESTED_EVENT,
  type TableAssistanceAcknowledgedEvent,
  type TableAssistanceRequestedEvent,
} from '../../floor/domain/table-assistance';
import {
  BRANCH_PULSE_BUMP_EVENT,
  BRANCH_PULSE_TOPICS,
  type BranchPulseBumpEvent,
  type BranchPulseTopic,
} from '../domain/branch-pulse';
import {
  STAFF_ALERT_CREATED_EVENT,
  type StaffAlertCreatedEvent,
} from '../domain/staff-alert-events';
import { BranchPulseHub } from './branch-pulse.hub';

@Injectable()
export class BranchPulseListener {
  private readonly logger = new Logger(BranchPulseListener.name);

  constructor(private readonly hub: BranchPulseHub) {}

  @OnEvent(ORDER_CREATED_EVENT)
  onOrderCreated(event: OrderCreatedEvent): void {
    this.bump(ORDER_CREATED_EVENT, event.branchId, ['kitchen', 'floor']);
  }

  @OnEvent(STATION_TICKET_STATUS_CHANGED_EVENT)
  onStationTicketStatusChanged(event: StationTicketStatusChangedEvent): void {
    this.bump(STATION_TICKET_STATUS_CHANGED_EVENT, event.branchId, [
      'kitchen',
      'floor',
    ]);
  }

  @OnEvent(STATION_TICKET_REPORTED_EVENT)
  onStationTicketReported(event: StationTicketReportedEvent): void {
    this.bump(STATION_TICKET_REPORTED_EVENT, event.branchId, ['kitchen']);
  }

  @OnEvent(ORDER_CANCELLED_EVENT)
  onOrderCancelled(event: OrderCancelledEvent): void {
    this.bump(ORDER_CANCELLED_EVENT, event.branchId, ['kitchen', 'floor']);
  }

  @OnEvent(TABLE_ASSISTANCE_REQUESTED_EVENT)
  onTableAssistanceRequested(event: TableAssistanceRequestedEvent): void {
    this.bump(TABLE_ASSISTANCE_REQUESTED_EVENT, event.branchId, ['floor']);
  }

  @OnEvent(TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT)
  onTableAssistanceAcknowledged(event: TableAssistanceAcknowledgedEvent): void {
    this.bump(TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT, event.branchId, ['floor']);
  }

  @OnEvent(STAFF_ALERT_CREATED_EVENT)
  onStaffAlertCreated(event: StaffAlertCreatedEvent): void {
    this.bump(STAFF_ALERT_CREATED_EVENT, event.branchId, ['alerts']);
  }

  @OnEvent(BRANCH_PULSE_BUMP_EVENT)
  onBranchPulseBump(event: BranchPulseBumpEvent): void {
    this.bump(
      BRANCH_PULSE_BUMP_EVENT,
      event.branchId,
      (Array.isArray(event.topics) ? event.topics : []).filter(
        (topic): topic is BranchPulseTopic =>
          BRANCH_PULSE_TOPICS.includes(topic),
      ),
    );
  }

  private bump(
    eventName: string,
    branchId: string,
    topics: BranchPulseTopic[],
  ): void {
    try {
      this.hub.bump(branchId, topics);
    } catch (error) {
      this.logger.warn(
        `No se pudo anunciar el cambio ${eventName} en la sucursal ${branchId}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
