import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TRACKER,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { ipOnlyThrottleTracker } from '../../common/http/ip-throttle-tracker';
import { AuthController } from './auth.controller';

describe('AuthController throttling', () => {
  it.each([
    ['login', 10],
    ['refresh', 30],
    ['loginWithPin', 10],
    ['changePassword', 5],
    ['setPin', 5],
    ['forgotPassword', 5],
    ['resetPassword', 10],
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

describe('AuthController password recovery routes', () => {
  it.each([
    ['forgotPassword', 202],
    ['resetPassword', 200],
  ] as const)(
    '%s is public, ip-only throttled and answers %s',
    (handlerName, status) => {
      const handler = Reflect.get(
        AuthController.prototype,
        handlerName,
      ) as object;

      expect(Reflect.getMetadata(THROTTLER_TRACKER + 'default', handler)).toBe(
        ipOnlyThrottleTracker,
      );
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(status);
      expect(Reflect.getMetadata('__guards__', handler)).toBeUndefined();
      expect(Reflect.getMetadata('__headers__', handler)).toEqual([
        { name: 'Cache-Control', value: 'no-store' },
      ]);
    },
  );
});
