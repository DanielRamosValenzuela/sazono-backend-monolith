import { Role } from '@prisma/client';
import { highestRole } from './actor-role';

describe('highestRole', () => {
  it('returns the most privileged role', () => {
    expect(highestRole([Role.WAITER, Role.SUPERVISOR])).toBe(Role.SUPERVISOR);
    expect(highestRole([Role.CASHIER, Role.ADMIN, Role.BAR])).toBe(Role.ADMIN);
  });

  it('returns null without roles', () => {
    expect(highestRole([])).toBeNull();
  });
});
