import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { AuthController } from './auth.controller';

describe('AuthController throttling', () => {
  it.each([
    ['login', 10],
    ['refresh', 30],
    ['loginWithPin', 10],
    ['changePassword', 5],
    ['setPin', 5],
  ] as const)('limits %s to %s requests per minute', (handlerName, limit) => {
    const handler = Reflect.get(
      AuthController.prototype,
      handlerName,
    ) as object;

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
      limit,
    );
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });
});
