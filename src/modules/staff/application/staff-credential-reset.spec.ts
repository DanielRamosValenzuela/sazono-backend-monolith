import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  assertIdentityBelongsOnlyToRestaurant,
  generateTemporaryPassword,
  SHARED_IDENTITY_CODE,
} from './staff-credential-reset';

describe('generateTemporaryPassword', () => {
  it('builds 12 unambiguous characters with lower, upper and digit', () => {
    for (let run = 0; run < 200; run += 1) {
      const password = generateTemporaryPassword();

      expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/\d/);
    }
  });

  it('does not repeat between calls', () => {
    expect(generateTemporaryPassword()).not.toBe(generateTemporaryPassword());
  });
});

describe('assertIdentityBelongsOnlyToRestaurant', () => {
  const staffCount = jest.fn();
  const platformCount = jest.fn();
  const prisma = {
    staffUser: { count: staffCount },
    platformAdmin: { count: platformCount },
  } as unknown as PrismaService;

  beforeEach(() => {
    jest.clearAllMocks();
    staffCount.mockResolvedValue(0);
    platformCount.mockResolvedValue(0);
  });

  it('passes when the identity only has a profile in this restaurant', async () => {
    await expect(
      assertIdentityBelongsOnlyToRestaurant(prisma, 'auth-1', 'restaurant-1'),
    ).resolves.toBeUndefined();
    expect(staffCount).toHaveBeenCalledWith({
      where: { authUserId: 'auth-1', restaurantId: { not: 'restaurant-1' } },
    });
    expect(platformCount).toHaveBeenCalledWith({
      where: { authUserId: 'auth-1' },
    });
  });

  it.each([
    ['another restaurant', 1, 0],
    ['a platform admin profile', 0, 1],
  ])(
    'rejects the identity when it also belongs to %s',
    async (_, staff, platform) => {
      staffCount.mockResolvedValue(staff);
      platformCount.mockResolvedValue(platform);

      const error: unknown = await assertIdentityBelongsOnlyToRestaurant(
        prisma,
        'auth-1',
        'restaurant-1',
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: SHARED_IDENTITY_CODE,
      });
    },
  );
});
