export const STATION_TICKET_READY_EVENT = 'station-ticket.ready';

export interface StationTicketReadyEvent {
  orderId: string;
  createdByStaffUserId: string | null;
  branchId?: string;
  label?: string;
  isCounter?: boolean;
  openedByStaffUserId?: string | null;
  assignedStaffUserId?: string | null;
  stationName?: string;
  partial?: boolean;
}

export const STATION_TICKET_REPORTED_EVENT = 'station-ticket.reported';

export interface StationTicketReportedEvent {
  stationTicketId: string;
  orderId: string;
  branchId: string;
  label: string;
  stationName: string;
  reason: string;
  reportedByStaffUserId: string;
}
