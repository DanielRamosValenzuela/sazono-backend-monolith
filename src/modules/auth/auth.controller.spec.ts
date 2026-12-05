import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { AuthController } from './auth.controller';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

const handlerOf = (handlerName: string) =>
  Reflect.get(AuthController.prototype, handlerName) as object;

describe('AuthController throttling', () => {
  it.each([
    ['login', 10],
    ['refresh', 30],
    ['logout', 30],
    ['logoutAll', 5],
    ['loginWithPin', 10],
    ['changePassword', 5],
    ['setPin', 5],
  ] as const)('limits %s to %s requests per minute', (handlerName, limit) => {
    const handler = handlerOf(handlerName);

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
      limit,
    );
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });
});

describe('AuthController session routes', () => {
  it.each(['logout', 'logoutAll'])('%s answers 204', (handlerName) => {
    expect(Reflect.getMetadata('__httpCode__', handlerOf(handlerName))).toBe(
      204,
    );
  });

  it('protects logout-all with the JWT guard and leaves logout public', () => {
    const guards = (handlerName: string) =>
      (Reflect.getMetadata('__guards__', handlerOf(handlerName)) ??
        []) as unknown[];

    expect(guards('logoutAll')).toContain(JwtAuthGuard);
    expect(guards('logout')).not.toContain(JwtAuthGuard);
  });

  it.each([
    ['logout', 'logout'],
    ['logoutAll', 'logout-all'],
    ['refresh', 'refresh'],
  ])('%s is mounted at %s', (handlerName, path) => {
    expect(Reflect.getMetadata('path', handlerOf(handlerName))).toBe(path);
  });
});
