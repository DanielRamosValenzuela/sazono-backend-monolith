import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TRACKER,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { ipOnlyThrottleTracker } from '../../common/http/ip-throttle-tracker';
import type { SupportSessionViewService } from '../../common/branch-access/support-session-view.service';
import type { PasswordRecoveryService } from './application/password-recovery.service';
import type { ProfileService } from './application/profile.service';
import { AuthController } from './auth.controller';
import type { AuthService } from './auth.service';
import type { JwtPayload } from './interfaces/jwt-payload.interface';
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
    ['forgotPassword', 5],
    ['resetPassword', 10],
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

describe('AuthController me', () => {
  const getCurrentUser = jest.fn();
  const profile = jest.fn();
  const controller = new AuthController(
    { getCurrentUser } as unknown as AuthService,
    {} as unknown as PasswordRecoveryService,
    {} as unknown as ProfileService,
    { profile } as unknown as SupportSessionViewService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('resolves the profile from the database for regular tokens', async () => {
    const user = { sub: 'auth-1', profileId: 'staff-1' } as JwtPayload;

    getCurrentUser.mockResolvedValue('db-profile');

    await expect(controller.me(user)).resolves.toBe('db-profile');
    expect(getCurrentUser).toHaveBeenCalledWith(user, { verifyFamily: true });
    expect(profile).not.toHaveBeenCalled();
  });

  it('returns the synthetic support profile with viewAs for a support token and never reads profiles by sub', async () => {
    const user = {
      sub: 'auth-1',
      profileId: 'session-1',
      imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
    } as JwtPayload;

    profile.mockResolvedValue('support-profile');

    await expect(controller.me(user)).resolves.toBe('support-profile');
    expect(profile).toHaveBeenCalledWith(user);
    expect(getCurrentUser).not.toHaveBeenCalled();
  });
});
