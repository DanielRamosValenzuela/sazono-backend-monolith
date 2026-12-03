import { Role } from '@prisma/client';

export const ORDER_TAKING_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.WAITER,
  Role.CASHIER,
  Role.KITCHEN,
];

export const PUBLISHED_MENU_READ_ROLES: Role[] = [
  ...ORDER_TAKING_ROLES,
  Role.BAR,
];

export const MENU_AVAILABILITY_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
  Role.KITCHEN,
  Role.BAR,
];

export const pickAvailabilityActorRole = (roles: Role[]): Role | null =>
  MENU_AVAILABILITY_ROLES.find((role) => roles.includes(role)) ?? null;
