import { Role } from '@prisma/client';

const ROLE_PRECEDENCE: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
  Role.WAITER,
  Role.KITCHEN,
  Role.BAR,
];

export function highestRole(roles: Role[]): Role | null {
  return ROLE_PRECEDENCE.find((role) => roles.includes(role)) ?? null;
}
