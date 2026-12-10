import { ConflictException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { PrismaService } from '../../../common/prisma/prisma.service';

export const SHARED_IDENTITY_CODE = 'STAFF_IDENTITY_SHARED';

const GENERATED_PASSWORD_LENGTH = 12;
const GENERATED_PASSWORD_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateTemporaryPassword(): string {
  let password: string;

  do {
    password = Array.from(
      { length: GENERATED_PASSWORD_LENGTH },
      () =>
        GENERATED_PASSWORD_ALPHABET[
          randomInt(GENERATED_PASSWORD_ALPHABET.length)
        ],
    ).join('');
  } while (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password)
  );

  return password;
}

export async function assertIdentityBelongsOnlyToRestaurant(
  prisma: PrismaService,
  authUserId: string,
  restaurantId: string,
): Promise<void> {
  const [otherRestaurants, platformProfiles] = await Promise.all([
    prisma.staffUser.count({
      where: {
        authUserId,
        restaurantId: { not: restaurantId },
      },
    }),
    prisma.platformAdmin.count({ where: { authUserId } }),
  ]);

  if (otherRestaurants > 0 || platformProfiles > 0) {
    throw new ConflictException({
      message:
        'Esta cuenta también pertenece a otro restaurante. La persona debe cambiar su contraseña desde su propio perfil.',
      code: SHARED_IDENTITY_CODE,
    });
  }
}
