import { BranchStatus, RestaurantStatus } from '@prisma/client';
import {
  QR_ORDERING_ENABLED_DEFAULT,
  isQrBranchAvailable,
  isQrOrderingEnabled,
} from './qr-branch-availability';

describe('qr branch availability', () => {
  it('matches the branch_settings.qr_ordering_enabled column default', () => {
    expect(QR_ORDERING_ENABLED_DEFAULT).toBe(true);
  });

  it.each([
    ['a missing settings row', null],
    ['an undefined settings row', undefined],
    ['a row without the flag', {}],
    ['an explicit true', { qrOrderingEnabled: true }],
  ])('treats %s as QR ordering enabled', (_label, settings) => {
    expect(isQrOrderingEnabled(settings)).toBe(true);
  });

  it('honours an explicit false', () => {
    expect(isQrOrderingEnabled({ qrOrderingEnabled: false })).toBe(false);
  });

  it('requires an active branch and an active restaurant', () => {
    const branch = (
      status: BranchStatus,
      restaurantStatus: RestaurantStatus,
    ) => ({ status, restaurant: { status: restaurantStatus } });

    expect(
      isQrBranchAvailable(branch(BranchStatus.ACTIVE, RestaurantStatus.ACTIVE)),
    ).toBe(true);
    expect(
      isQrBranchAvailable(
        branch(BranchStatus.INACTIVE, RestaurantStatus.ACTIVE),
      ),
    ).toBe(false);
    expect(
      isQrBranchAvailable(
        branch(BranchStatus.ACTIVE, RestaurantStatus.INACTIVE),
      ),
    ).toBe(false);
  });
});
