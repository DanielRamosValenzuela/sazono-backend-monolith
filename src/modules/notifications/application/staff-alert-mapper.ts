import type { Role, StaffAlert } from '@prisma/client';
import type { StaffAlertResponseDto } from '../presentation/http/dto/staff-alert.dto';

export const STAFF_ALERT_ROLES: Role[] = [
  'ADMIN',
  'SUPERVISOR',
  'CASHIER',
  'WAITER',
  'KITCHEN',
  'BAR',
];

export const formatStaffName = (person: {
  firstName?: string | null;
  lastName?: string | null;
}): string =>
  [person.firstName, person.lastName]
    .filter((part): part is string => Boolean(part))
    .join(' ');

export const mapStaffAlert = (
  alert: StaffAlert,
  senderName: string,
  viewerStaffUserId: string,
): StaffAlertResponseDto => ({
  alertId: alert.id,
  branchId: alert.branchId,
  message: alert.message,
  targetRoles: alert.targetRoles as Role[],
  createdAt: alert.createdAt.toISOString(),
  sender: {
    staffUserId: alert.createdByStaffUserId,
    name: senderName,
    role: alert.createdByRole,
  },
  mine: alert.createdByStaffUserId === viewerStaffUserId,
});
