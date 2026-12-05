import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';

export const STAFF_OUT_OF_SCOPE_CODE = 'STAFF_OUT_OF_SCOPE';

type ScopedRole = { branchId: string; role: Role };

export function isStaffVisibleToAdmin(
  adminBranchIds: ReadonlySet<string>,
  roles: ScopedRole[],
): boolean {
  return (
    roles.length === 0 ||
    roles.some((branchRole) => adminBranchIds.has(branchRole.branchId))
  );
}

export function assertStaffVisibleToAdmin(
  adminBranchIds: ReadonlySet<string>,
  roles: ScopedRole[],
): void {
  if (!isStaffVisibleToAdmin(adminBranchIds, roles)) {
    throw new NotFoundException({
      code: 'STAFF_USER_NOT_FOUND',
      message: 'El usuario staff no existe en el restaurante autenticado.',
    });
  }
}

export function assertStaffEntirelyInScope(
  adminBranchIds: ReadonlySet<string>,
  roles: ScopedRole[],
): void {
  if (roles.some((branchRole) => !adminBranchIds.has(branchRole.branchId))) {
    throw outOfScope();
  }
}

export function assertStaffCredentialsManageable(
  adminBranchIds: ReadonlySet<string>,
  roles: ScopedRole[],
): void {
  if (roles.length === 0) {
    throw outOfScope();
  }

  assertStaffEntirelyInScope(adminBranchIds, roles);
}

export function assertNoAdminRoleOutOfScope(
  adminBranchIds: ReadonlySet<string>,
  roles: ScopedRole[],
): void {
  if (
    roles.some(
      (branchRole) =>
        branchRole.role === Role.ADMIN &&
        !adminBranchIds.has(branchRole.branchId),
    )
  ) {
    throw outOfScope();
  }
}

export function keepRolesInScope<T extends { branchId: string }>(
  adminBranchIds: ReadonlySet<string>,
  roles: T[],
): T[] {
  return roles.filter((branchRole) => adminBranchIds.has(branchRole.branchId));
}

function outOfScope(): ForbiddenException {
  return new ForbiddenException({
    message:
      'No puedes modificar a un usuario con acceso a sucursales que no administras.',
    code: STAFF_OUT_OF_SCOPE_CODE,
  });
}
