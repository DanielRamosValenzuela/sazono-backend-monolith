export const TABLE_ASSISTANCE_TYPES = ['WAITER', 'BILL'] as const;

export type TableAssistanceType = (typeof TABLE_ASSISTANCE_TYPES)[number];

export const TABLE_ASSISTANCE_REQUESTED_EVENT = 'table-assistance.requested';

export interface TableAssistanceRequestedEvent {
  branchId: string;
  tableId: string;
  tableName: string;
  tableSessionId: string | null;
  assignedStaffUserId: string | null;
  type: TableAssistanceType;
}

export const TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT =
  'table-assistance.acknowledged';

export interface TableAssistanceAcknowledgedEvent {
  branchId: string;
  tableId: string;
}
