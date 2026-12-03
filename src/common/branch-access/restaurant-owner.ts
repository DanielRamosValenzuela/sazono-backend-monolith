import { ForbiddenException } from '@nestjs/common';

export const RESTAURANT_OWNER_REQUIRED_CODE = 'RESTAURANT_OWNER_REQUIRED';

export function isOwnerOfAllBranches(
  adminBranchCount: number,
  restaurantBranchCount: number,
): boolean {
  return adminBranchCount > 0 && adminBranchCount >= restaurantBranchCount;
}

export function assertRestaurantOwner(
  context: { adminBranchIds: Set<string>; isRestaurantOwner: boolean },
  action: string,
): void {
  if (context.adminBranchIds.size === 0) {
    throw new ForbiddenException(
      `Debes tener al menos un rol ADMIN para ${action}.`,
    );
  }

  if (!context.isRestaurantOwner) {
    throw new ForbiddenException({
      message: `Solo un ADMIN de todas las sucursales del restaurante puede ${action}.`,
      code: RESTAURANT_OWNER_REQUIRED_CODE,
    });
  }
}
