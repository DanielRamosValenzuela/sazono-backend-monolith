import type { Role } from '@prisma/client';

export const STAFF_ALERT_CREATED_EVENT = 'staff-alert.created';

export interface StaffAlertCreatedEvent {
  alertId: string;
  branchId: string;
  targetRoles: Role[];
  senderStaffUserId: string;
  senderName: string;
  senderRole: Role;
  message: string;
}

export const STAFF_ROLE_LABEL_ES: Record<Role, string> = {
  ADMIN: 'Administrador',
  SUPERVISOR: 'Supervisor',
  CASHIER: 'Cajero',
  WAITER: 'Mesero',
  KITCHEN: 'Cocina',
  BAR: 'Barra',
};
