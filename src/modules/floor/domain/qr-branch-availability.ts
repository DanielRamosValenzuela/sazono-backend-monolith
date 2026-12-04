import { BranchStatus, RestaurantStatus } from '@prisma/client';

export const QR_ORDERING_ENABLED_DEFAULT = true;

export function isQrBranchAvailable(branch: {
  status: BranchStatus;
  restaurant: { status: RestaurantStatus };
}): boolean {
  return (
    branch.status === BranchStatus.ACTIVE &&
    branch.restaurant.status === RestaurantStatus.ACTIVE
  );
}

export function isQrOrderingEnabled(
  settings: { qrOrderingEnabled?: boolean } | null | undefined,
): boolean {
  return settings?.qrOrderingEnabled ?? QR_ORDERING_ENABLED_DEFAULT;
}
