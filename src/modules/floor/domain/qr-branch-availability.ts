import { BranchStatus, RestaurantStatus } from '@prisma/client';

export function isQrBranchAvailable(branch: {
  status: BranchStatus;
  restaurant: { status: RestaurantStatus };
}): boolean {
  return (
    branch.status === BranchStatus.ACTIVE &&
    branch.restaurant.status === RestaurantStatus.ACTIVE
  );
}
