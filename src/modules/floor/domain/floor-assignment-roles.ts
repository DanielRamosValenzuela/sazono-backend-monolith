import { Role } from '@prisma/client';

export const FLOOR_ASSIGN_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.WAITER,
  Role.CASHIER,
];

export const FLOOR_REASSIGN_ANYONE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
];

export const TABLE_SESSION_REASSIGNED_AUDIT_ACTION = 'TABLE_SESSION_REASSIGNED';

export const TABLE_ASSIGNED_TO_OTHER_STAFF_CODE =
  'TABLE_ASSIGNED_TO_OTHER_STAFF';

export const TABLE_ASSIGNED_TO_OTHER_STAFF_MESSAGE =
  'Esta mesa ya está asignada a otro mesero. Pide a un administrador o supervisor que te la reasigne.';

export const TABLE_ASSIGN_SELF_ONLY_CODE = 'TABLE_ASSIGN_SELF_ONLY';

export const TABLE_ASSIGNMENT_CHANGED_CODE = 'TABLE_ASSIGNMENT_CHANGED';
