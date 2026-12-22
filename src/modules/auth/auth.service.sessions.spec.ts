import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import type { StringValue } from 'ms';
import { JwtService } from '@nestjs/jwt';
import {
  PlatformAdminStatus,
  PlatformRole,
  RestaurantStatus,
  StaffUserStatus,
} from '@prisma/client';
import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../common/prisma/prisma.service';
import type { LoginAttemptsService } from './application/login-attempts.service';
import type { AuthProvider } from './application/ports/auth-provider.port';
import {
  refreshTokenReusedError,
  sessionRevokedError,
} from './application/refresh-session.errors';
import type { RefreshSessionService } from './application/refresh-session.service';
import { AuthService } from './auth.service';
import { LoginProfileType } from './dto/login.dto';

const ACCESS_SECRET = 'access-secret-for-tests-0123456789abcdef';
const REFRESH_SECRET = 'refresh-secret-for-tests-0123456789abcdef';
const META = { ip: '203.0.113.7', userAgent: 'Mozilla/5.0 (jest)' };

type Decoded = Record<string, unknown> & {
  sid?: string;
  jti?: string;
  type?: string;
  exp: number;
};

describe('AuthService sessions', () => {
  const signInWithPasswordMock = jest.fn();
  const getUserByIdMock = jest.fn();
  const updatePasswordMock = jest.fn();
  const authProvider = {
    signInWithPassword: signInWithPasswordMock,
    getUserById: getUserByIdMock,
    updatePassword: updatePasswordMock,
  } as unknown as AuthProvider;

  const restaurantFindUniqueMock = jest.fn();
  const platformAdminFindManyMock = jest.fn();
  const staffUserFindManyMock = jest.fn();
  const staffUserFindUniqueMock = jest.fn();
  const staffUserUpdateMock = jest.fn();
  const executeRawMock = jest.fn();
  const queryRawMock = jest.fn();
  const deviceTokenDeleteManyMock = jest.fn();
  const prisma = {
    staffDeviceToken: { deleteMany: deviceTokenDeleteManyMock },
    $executeRaw: executeRawMock,
    $queryRaw: queryRawMock,
    restaurant: { findUnique: restaurantFindUniqueMock },
    platformAdmin: { findMany: platformAdminFindManyMock },
    staffUser: {
      findMany: staffUserFindManyMock,
      findUnique: staffUserFindUniqueMock,
      update: staffUserUpdateMock,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  } as unknown as PrismaService;

  const loginAttempts = {
    reserve: jest.fn().mockResolvedValue(undefined),
    clear: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
  } as unknown as LoginAttemptsService;

  const auditRecordMock = jest.fn().mockResolvedValue(undefined);
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const isAvailableMock = jest.fn();
  const registerMock = jest.fn();
  const rotateMock = jest.fn();
  const rejectRotationMock = jest.fn();
  const revokeFamilyMock = jest.fn();
  const revokeAllForAuthUserMock = jest.fn();
  const assertFamilyActiveMock = jest.fn();
  const purgeExpiredMock = jest.fn();
  const sessions = {
    isAvailable: isAvailableMock,
    register: registerMock,
    rotate: rotateMock,
    rejectRotation: rejectRotationMock,
    revokeFamily: revokeFamilyMock,
    revokeAllForAuthUser: revokeAllForAuthUserMock,
    assertFamilyActive: assertFamilyActiveMock,
    purgeExpired: purgeExpiredMock,
  } as unknown as RefreshSessionService;

  const jwtService = new JwtService({
    secret: ACCESS_SECRET,
    signOptions: { expiresIn: '1h' },
  });
  const configValues: Record<string, string> = {
    JWT_ACCESS_TOKEN_EXPIRES_IN: '1h',
    JWT_REFRESH_TOKEN_SECRET: REFRESH_SECRET,
    JWT_REFRESH_TOKEN_EXPIRES_IN: '30d',
  };
  const configService = {
    get: (key: string) => configValues[key],
  } as unknown as ConfigService;

  const staffRecord = (overrides: Record<string, unknown> = {}) => ({
    id: 'staff-1',
    authUserId: 'auth-1',
    restaurantId: 'restaurant-1',
    firstName: 'Ana',
    lastName: 'Diaz',
    status: StaffUserStatus.ACTIVE,
    pinHash: null,
    restaurant: {
      status: RestaurantStatus.ACTIVE,
      slug: 'resto',
      _count: { branches: 1 },
    },
    branchRoles: [],
    ...overrides,
  });

  const platformRecord = (overrides: Record<string, unknown> = {}) => ({
    id: 'platform-1',
    authUserId: 'auth-1',
    firstName: 'Pia',
    lastName: 'Admin',
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.OWNER,
    ...overrides,
  });

  const decode = (token: string) => new JwtService().decode<Decoded>(token);

  const refreshTokenFor = (
    claims: Record<string, unknown>,
    options: { jwtid?: string; expiresIn?: StringValue | number } = {},
  ) =>
    jwtService.signAsync(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
        type: 'refresh',
        ...claims,
      },
      {
        secret: REFRESH_SECRET,
        expiresIn: options.expiresIn ?? '30d',
        ...(options.jwtid ? { jwtid: options.jwtid } : {}),
      },
    );

  const caught = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('the call was expected to reject');
      },
      (error: unknown) => error as UnauthorizedException & ForbiddenException,
    );

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
    updatePasswordMock.mockResolvedValue(undefined);
    platformAdminFindManyMock.mockResolvedValue([]);
    staffUserFindManyMock.mockResolvedValue([staffRecord()]);
    staffUserFindUniqueMock.mockResolvedValue(staffRecord());
    staffUserUpdateMock.mockResolvedValue({});
    executeRawMock.mockResolvedValue(1);
    queryRawMock.mockResolvedValue([{ attempts: 1, locked_until: null }]);
    isAvailableMock.mockResolvedValue(true);
    registerMock.mockResolvedValue(undefined);
    rotateMock.mockResolvedValue(true);
    revokeFamilyMock.mockResolvedValue(undefined);
    revokeAllForAuthUserMock.mockResolvedValue(0);
    assertFamilyActiveMock.mockResolvedValue(undefined);
    purgeExpiredMock.mockResolvedValue(undefined);
    service = new AuthService(
      prisma,
      authProvider,
      jwtService,
      configService,
      loginAttempts,
      auditService,
      sessions,
    );
  });

  describe('login', () => {
    const loginDto = {
      email: 'ana@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.STAFF,
    };

    it('gives staff tokens a shared sid, a jti on the refresh token only, and registers the family', async () => {
      const response = await service.login(loginDto, META);
      const access = decode(response.accessToken);
      const refresh = decode(response.refreshToken);

      expect(access.sid).toMatch(/^[0-9a-f-]{36}$/);
      expect(refresh.sid).toBe(access.sid);
      expect(refresh.type).toBe('refresh');
      expect(refresh.jti).toMatch(/^[0-9a-f-]{36}$/);
      expect(access.jti).toBeUndefined();
      expect(access.type).toBeUndefined();
      expect(registerMock).toHaveBeenCalledTimes(1);
      expect(registerMock).toHaveBeenCalledWith({
        familyId: access.sid,
        jti: refresh.jti,
        expiresAt: new Date(refresh.exp * 1000),
        authUserId: 'auth-1',
        profileType: 'staff',
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
        userAgent: META.userAgent,
      });
    });

    it('registers a platform admin family without a restaurant', async () => {
      staffUserFindManyMock.mockResolvedValue([]);
      platformAdminFindManyMock.mockResolvedValue([platformRecord()]);

      await service.login(
        { ...loginDto, profileType: LoginProfileType.PLATFORM_ADMIN },
        META,
      );

      expect(registerMock).toHaveBeenCalledWith(
        expect.objectContaining({
          profileType: 'platform_admin',
          profileId: 'platform-1',
          restaurantId: null,
        }),
      );
    });

    it('truncates the user agent to 300 characters and accepts a missing one', async () => {
      await service.login(loginDto, { ip: null, userAgent: 'x'.repeat(500) });
      await service.login(loginDto);

      const calls = registerMock.mock.calls as Array<
        [{ userAgent: string | null }]
      >;

      expect(calls[0][0].userAgent).toHaveLength(300);
      expect(calls[1][0].userAgent).toBeNull();
    });

    it('issues tokens without sid and registers nothing when the table is missing', async () => {
      isAvailableMock.mockResolvedValue(false);

      const response = await service.login(loginDto, META);

      expect(decode(response.accessToken).sid).toBeUndefined();
      expect(decode(response.refreshToken).sid).toBeUndefined();
      expect(decode(response.refreshToken).jti).toBeUndefined();
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('fires the purge without waiting and survives a purge failure', async () => {
      let release: () => void = () => undefined;
      purgeExpiredMock.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );

      await expect(service.login(loginDto, META)).resolves.toBeDefined();
      expect(purgeExpiredMock).toHaveBeenCalledTimes(1);
      release();

      purgeExpiredMock.mockRejectedValueOnce(new Error('purge failed'));

      await expect(service.login(loginDto, META)).resolves.toBeDefined();
    });

    it('does not hand out tokens when registering the family fails', async () => {
      registerMock.mockRejectedValueOnce(new Error('insert failed'));

      await expect(service.login(loginDto, META)).rejects.toThrow(
        'insert failed',
      );
    });
  });

  describe('loginWithPin', () => {
    const pinHash =
      '$2b$10$abcdefghijklmnopqrstuuMTRBhqNqk3A8wfL3ZP4ezjqkNsd7qDK';

    it('creates a new family for every PIN login', async () => {
      staffUserFindUniqueMock.mockResolvedValue(
        staffRecord({ pinHash: bcrypt.hashSync('4827', 4) }),
      );

      const first = await service.loginWithPin(
        { staffUserId: 'staff-1', pin: '4827' },
        META,
      );
      const second = await service.loginWithPin(
        { staffUserId: 'staff-1', pin: '4827' },
        META,
      );

      expect(decode(first.accessToken).sid).toBeDefined();
      expect(decode(first.accessToken).sid).not.toBe(
        decode(second.accessToken).sid,
      );
      expect(registerMock).toHaveBeenCalledTimes(2);
      expect(registerMock).toHaveBeenCalledWith(
        expect.objectContaining({
          profileType: 'staff',
          profileId: 'staff-1',
          userAgent: META.userAgent,
        }),
      );
      expect(purgeExpiredMock).toHaveBeenCalledTimes(2);
    });

    it('answers PIN_INVALID for a disabled account exactly like a wrong PIN', async () => {
      staffUserFindUniqueMock.mockResolvedValueOnce(
        staffRecord({ status: StaffUserStatus.DISABLED, pinHash }),
      );
      const disabled = await caught(
        service.loginWithPin({ staffUserId: 'staff-1', pin: '4827' }, META),
      );

      staffUserFindUniqueMock.mockResolvedValueOnce(null);
      const unknown = await caught(
        service.loginWithPin({ staffUserId: 'staff-9', pin: '4827' }, META),
      );

      expect(disabled.getResponse()).toEqual(unknown.getResponse());
      expect(disabled.getResponse()).toMatchObject({
        statusCode: 401,
        code: 'PIN_INVALID',
      });
      expect(registerMock).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    it('rotates inside the same family with a new jti and returns tokens carrying the same sid', async () => {
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const response = await service.refresh(presented, META);
      const access = decode(response.accessToken);
      const refresh = decode(response.refreshToken);

      expect(access.sid).toBe('family-1');
      expect(refresh.sid).toBe('family-1');
      expect(refresh.jti).toBeDefined();
      expect(refresh.jti).not.toBe('jti-old');
      expect(rotateMock).toHaveBeenCalledWith({
        presentedJti: 'jti-old',
        newJti: refresh.jti,
        newExpiresAt: new Date(refresh.exp * 1000),
      });
      expect(rejectRotationMock).not.toHaveBeenCalled();
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('propagates the rejection of a token that could not be rotated', async () => {
      rotateMock.mockResolvedValue(false);
      rejectRotationMock.mockRejectedValue(refreshTokenReusedError());
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const error = await caught(service.refresh(presented, META));

      expect(error.getResponse()).toMatchObject({
        statusCode: 401,
        code: 'REFRESH_TOKEN_REUSED',
      });
      expect(rejectRotationMock).toHaveBeenCalledWith('jti-old', META);
    });

    it('does not consume the token when the profile is disabled', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
      ]);
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const error = await caught(service.refresh(presented, META));

      expect(error.getResponse()).toMatchObject({
        statusCode: 401,
        code: 'ACCOUNT_DISABLED',
      });
      expect(rotateMock).not.toHaveBeenCalled();
    });

    it('does not consume the token when the password changed after it was issued', async () => {
      getUserByIdMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: 'ana@resto.cl',
        sessionsValidAfter: Math.floor(Date.now() / 1000) + 3600,
      });
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const error = await caught(service.refresh(presented, META));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(rotateMock).not.toHaveBeenCalled();
    });

    it('checks the profile before rotating', async () => {
      const order: string[] = [];
      getUserByIdMock.mockImplementation(() => {
        order.push('profile');
        return Promise.resolve({ authUserId: 'auth-1', email: 'a@b.cl' });
      });
      rotateMock.mockImplementation(() => {
        order.push('rotate');
        return Promise.resolve(true);
      });
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      await service.refresh(presented, META);

      expect(order).toEqual(['profile', 'rotate']);
    });

    it('exchanges a legacy token (no sid) for a brand new family', async () => {
      const legacy = await refreshTokenFor({});

      const response = await service.refresh(legacy, META);
      const access = decode(response.accessToken);
      const refresh = decode(response.refreshToken);

      expect(access.sid).toBeDefined();
      expect(refresh.sid).toBe(access.sid);
      expect(refresh.jti).toBeDefined();
      expect(registerMock).toHaveBeenCalledWith(
        expect.objectContaining({ familyId: access.sid, jti: refresh.jti }),
      );
      expect(rotateMock).not.toHaveBeenCalled();
    });

    it('treats a token with sid but without jti as legacy', async () => {
      const presented = await refreshTokenFor({ sid: 'family-1' });

      const response = await service.refresh(presented, META);

      expect(decode(response.accessToken).sid).not.toBe('family-1');
      expect(registerMock).toHaveBeenCalledTimes(1);
      expect(rotateMock).not.toHaveBeenCalled();
    });

    it('issues a pair without sid and without rotating when the table is missing', async () => {
      isAvailableMock.mockResolvedValue(false);
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const response = await service.refresh(presented, META);

      expect(decode(response.accessToken).sid).toBeUndefined();
      expect(decode(response.refreshToken).sid).toBeUndefined();
      expect(rotateMock).not.toHaveBeenCalled();
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('answers REFRESH_TOKEN_INVALID for a bad signature, an access token and an expired token', async () => {
      const otherSecret = await new JwtService().signAsync(
        { sub: 'auth-1', type: 'refresh' },
        { secret: 'another-secret-0123456789abcdef0123456789' },
      );
      const access = await jwtService.signAsync({
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
      });
      const expired = await refreshTokenFor({}, { expiresIn: -10 });

      for (const token of [otherSecret, access, expired, 'garbage']) {
        const error = await caught(service.refresh(token, META));

        expect(error.getResponse()).toMatchObject({
          statusCode: 401,
          code: 'REFRESH_TOKEN_INVALID',
        });
      }
      expect(getUserByIdMock).not.toHaveBeenCalled();
    });

    it('keeps two simultaneous refreshes of the same token as two independent pairs of one family', async () => {
      const presented = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const [first, second] = await Promise.all([
        service.refresh(presented, META),
        service.refresh(presented, META),
      ]);

      expect(decode(first.refreshToken).sid).toBe('family-1');
      expect(decode(second.refreshToken).sid).toBe('family-1');
      expect(decode(first.refreshToken).jti).not.toBe(
        decode(second.refreshToken).jti,
      );
      expect(rotateMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('logout', () => {
    it('revokes the family of a valid refresh token', async () => {
      const token = await refreshTokenFor({ sid: 'family-1' }, { jwtid: 'j' });

      await expect(service.logout(token)).resolves.toBeUndefined();

      expect(revokeFamilyMock).toHaveBeenCalledWith('family-1', 'LOGOUT');
    });

    it('revokes with an expired but correctly signed token', async () => {
      const token = await refreshTokenFor(
        { sid: 'family-1' },
        { jwtid: 'j', expiresIn: -10 },
      );

      await service.logout(token);

      expect(revokeFamilyMock).toHaveBeenCalledWith('family-1', 'LOGOUT');
    });

    it('silently ignores garbage, a wrong signature, a legacy token and an access token', async () => {
      const otherSecret = await new JwtService().signAsync(
        { sub: 'a', sid: 'family-1', type: 'refresh' },
        { secret: 'another-secret-0123456789abcdef0123456789' },
      );
      const access = await jwtService.signAsync({
        sub: 'auth-1',
        sid: 'family-1',
      });
      const legacy = await refreshTokenFor({});

      for (const token of ['garbage', otherSecret, access, legacy]) {
        await expect(service.logout(token)).resolves.toBeUndefined();
      }

      expect(revokeFamilyMock).not.toHaveBeenCalled();
    });

    it('does not throw when the session service fails', async () => {
      revokeFamilyMock.mockRejectedValueOnce(new Error('db down'));
      const token = await refreshTokenFor({ sid: 'family-1' }, { jwtid: 'j' });

      await expect(service.logout(token)).resolves.toBeUndefined();
    });
  });

  describe('logoutAll', () => {
    const staffUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
      sid: 'family-1',
    };

    it('revokes every family of the identity and audits for staff with ip and agent', async () => {
      revokeAllForAuthUserMock.mockResolvedValue(3);

      await service.logoutAll(staffUser, META);

      expect(deviceTokenDeleteManyMock).toHaveBeenCalledWith({
        where: { staffUser: { authUserId: 'auth-1' } },
      });

      expect(revokeAllForAuthUserMock).toHaveBeenCalledWith(
        'auth-1',
        'LOGOUT_ALL',
      );
      expect(auditRecordMock).toHaveBeenCalledWith(null, {
        restaurantId: 'restaurant-1',
        branchId: null,
        actorStaffUserId: 'staff-1',
        actorPlatformAdminId: null,
        actorRole: null,
        action: 'AUTH_LOGOUT_ALL',
        entityType: 'AuthSession',
        entityId: 'auth-1',
        after: { revokedSessions: 3 },
        ip: META.ip,
        userAgent: META.userAgent,
      });
    });

    it('audits the platform admin actor without a restaurant', async () => {
      await service.logoutAll(
        {
          sub: 'auth-1',
          profileType: LoginProfileType.PLATFORM_ADMIN,
          profileId: 'platform-1',
        },
        META,
      );

      expect(deviceTokenDeleteManyMock).not.toHaveBeenCalled();
      expect(auditRecordMock).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          restaurantId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          after: { revokedSessions: 0 },
        }),
      );
    });
  });

  describe('getCurrentUser and changePassword', () => {
    const staffUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
      sid: 'family-1',
    };

    it('verifies the family only when asked and when the token has a sid', async () => {
      await service.getCurrentUser(staffUser);
      await service.getCurrentUser(staffUser, { verifyFamily: false });
      await service.getCurrentUser(
        { ...staffUser, sid: undefined },
        { verifyFamily: true },
      );

      expect(assertFamilyActiveMock).not.toHaveBeenCalled();

      await service.getCurrentUser(staffUser, { verifyFamily: true });

      expect(assertFamilyActiveMock).toHaveBeenCalledWith('family-1');
    });

    it('answers SESSION_REVOKED when the family was closed', async () => {
      assertFamilyActiveMock.mockRejectedValue(sessionRevokedError());

      const error = await caught(
        service.getCurrentUser(staffUser, { verifyFamily: true }),
      );

      expect(error.getResponse()).toMatchObject({
        statusCode: 401,
        code: 'SESSION_REVOKED',
      });
    });

    it('starts the family check in parallel with the profile queries', async () => {
      const started: string[] = [];
      getUserByIdMock.mockImplementation(() => {
        started.push('identity');
        return Promise.resolve({ authUserId: 'auth-1', email: 'a@b.cl' });
      });
      staffUserFindManyMock.mockImplementation(() => {
        started.push('profiles');
        return Promise.resolve([staffRecord()]);
      });
      assertFamilyActiveMock.mockImplementation(() => {
        started.push('family');
        return Promise.resolve();
      });

      await service.getCurrentUser(staffUser, { verifyFamily: true });

      expect(started).toHaveLength(3);
      expect(started).toEqual(
        expect.arrayContaining(['identity', 'profiles', 'family']),
      );
    });

    it('revokes every family before signing the new tokens and answers with a new sid', async () => {
      const order: string[] = [];
      updatePasswordMock.mockImplementation(() => {
        order.push('updatePassword');
        return Promise.resolve();
      });
      revokeAllForAuthUserMock.mockImplementation(() => {
        order.push('revoke');
        return Promise.resolve(2);
      });
      registerMock.mockImplementation(() => {
        order.push('register');
        return Promise.resolve();
      });

      const response = await service.changePassword(
        staffUser,
        { currentPassword: 'Password123!', newPassword: 'Nueva12345!' },
        META,
      );

      expect(order).toEqual(['updatePassword', 'revoke', 'register']);
      expect(revokeAllForAuthUserMock).toHaveBeenCalledWith(
        'auth-1',
        'PASSWORD_CHANGED',
      );
      expect(decode(response.accessToken).sid).toBeDefined();
      expect(decode(response.accessToken).sid).not.toBe('family-1');
    });
  });

  describe('platform role', () => {
    const loginDto = {
      email: 'pia@sazono.cl',
      password: 'Password123!',
      profileType: LoginProfileType.PLATFORM_ADMIN,
    };
    const platformUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.PLATFORM_ADMIN,
      profileId: 'platform-1',
    };

    beforeEach(() => {
      staffUserFindManyMock.mockResolvedValue([]);
    });

    it.each([PlatformRole.OWNER, PlatformRole.SUPPORT])(
      'login puts %s in both tokens and in the profile',
      async (role) => {
        platformAdminFindManyMock.mockResolvedValue([platformRecord({ role })]);

        const response = await service.login(loginDto, META);

        expect(response.user.platformRole).toBe(role);
        expect(decode(response.accessToken).platformRole).toBe(role);
        expect(decode(response.refreshToken).platformRole).toBe(role);
      },
    );

    it('does not add the claim or the profile field to staff sessions', async () => {
      staffUserFindManyMock.mockResolvedValue([staffRecord()]);

      const response = await service.login(
        { ...loginDto, profileType: LoginProfileType.STAFF },
        META,
      );

      expect(decode(response.accessToken)).not.toHaveProperty('platformRole');
      expect(response.user).not.toHaveProperty('platformRole');
    });

    it('refresh takes the role from the database, not from the old token', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        platformRecord({ role: PlatformRole.SUPPORT }),
      ]);
      const presented = await refreshTokenFor(
        {
          ...platformUser,
          restaurantId: undefined,
          platformRole: PlatformRole.OWNER,
          sid: 'family-1',
        },
        { jwtid: 'jti-old' },
      );

      const response = await service.refresh(presented, META);

      expect(response.user.platformRole).toBe(PlatformRole.SUPPORT);
      expect(decode(response.accessToken).platformRole).toBe(
        PlatformRole.SUPPORT,
      );
    });

    it('refresh upgrades a legacy token that had no role claim', async () => {
      platformAdminFindManyMock.mockResolvedValue([platformRecord()]);
      const presented = await refreshTokenFor(
        { ...platformUser, restaurantId: undefined, sid: 'family-1' },
        { jwtid: 'jti-old' },
      );

      const response = await service.refresh(presented, META);

      expect(decode(response.accessToken).platformRole).toBe(
        PlatformRole.OWNER,
      );
    });

    it('changePassword keeps the role in the new tokens', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        platformRecord({ role: PlatformRole.SUPPORT }),
      ]);

      const response = await service.changePassword(
        platformUser,
        { currentPassword: 'Password123!', newPassword: 'Nueva12345!' },
        META,
      );

      expect(decode(response.accessToken).platformRole).toBe(
        PlatformRole.SUPPORT,
      );
      expect(response.user.platformRole).toBe(PlatformRole.SUPPORT);
    });

    it('getCurrentUser (GET /auth/me) returns the role of the platform profile', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        platformRecord({ role: PlatformRole.SUPPORT }),
      ]);

      await expect(service.getCurrentUser(platformUser)).resolves.toMatchObject(
        {
          profileType: LoginProfileType.PLATFORM_ADMIN,
          platformRole: 'SUPPORT',
        },
      );
    });
  });

  describe('disabled accounts', () => {
    const loginDto = {
      email: 'ana@resto.cl',
      password: 'Password123!',
    };
    const disabledCode = (error: UnauthorizedException) =>
      error.getResponse() as { statusCode: number; code: string };

    it('answers 401 ACCOUNT_DISABLED when the only staff profile is disabled', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
      ]);

      const error = await caught(service.login(loginDto, META));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(disabledCode(error)).toMatchObject({
        statusCode: 401,
        code: 'ACCOUNT_DISABLED',
      });
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('answers ACCOUNT_DISABLED for the requested restaurant even if another one is active', async () => {
      restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-1' });
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
        staffRecord({
          id: 'staff-2',
          restaurantId: 'restaurant-2',
        }),
      ]);

      const error = await caught(
        service.login(
          {
            ...loginDto,
            profileType: LoginProfileType.STAFF,
            restaurantSlug: 'resto',
          },
          META,
        ),
      );

      expect(disabledCode(error).code).toBe('ACCOUNT_DISABLED');
    });

    it('lets the identity into the active profile when no restaurant was requested', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
        staffRecord({ id: 'staff-2', restaurantId: 'restaurant-2' }),
      ]);

      const response = await service.login(loginDto, META);

      expect(response.user.profileId).toBe('staff-2');
    });

    it('answers ACCOUNT_DISABLED for a disabled profile next to an invited one', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
        staffRecord({
          id: 'staff-2',
          restaurantId: 'restaurant-2',
          status: StaffUserStatus.INVITED,
        }),
      ]);

      const error = await caught(service.login(loginDto, META));

      expect(disabledCode(error).code).toBe('ACCOUNT_DISABLED');
    });

    it('answers ACCOUNT_DISABLED for a disabled platform admin', async () => {
      staffUserFindManyMock.mockResolvedValue([]);
      platformAdminFindManyMock.mockResolvedValue([
        platformRecord({ status: PlatformAdminStatus.DISABLED }),
      ]);

      const error = await caught(
        service.login(
          { ...loginDto, profileType: LoginProfileType.PLATFORM_ADMIN },
          META,
        ),
      );

      expect(disabledCode(error).code).toBe('ACCOUNT_DISABLED');
    });

    it('keeps the 403 for an invited or missing profile', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.INVITED }),
      ]);
      const invited = await caught(service.login(loginDto, META));

      staffUserFindManyMock.mockResolvedValue([]);
      const missing = await caught(service.login(loginDto, META));

      expect(invited).toBeInstanceOf(ForbiddenException);
      expect(missing).toBeInstanceOf(ForbiddenException);
      expect(invited.message).toBe(
        'La identidad no tiene un perfil staff activo.',
      );
    });

    it('answers ACCOUNT_DISABLED from /auth/me for a disabled staff profile', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
      ]);

      const error = await caught(
        service.getCurrentUser(
          {
            sub: 'auth-1',
            profileType: LoginProfileType.STAFF,
            profileId: 'staff-1',
            restaurantId: 'restaurant-1',
          },
          { verifyFamily: true },
        ),
      );

      expect(disabledCode(error).code).toBe('ACCOUNT_DISABLED');
    });

    it('answers ACCOUNT_DISABLED from /auth/me when the profile of the token restaurant is disabled but another restaurant is active', async () => {
      staffUserFindManyMock.mockResolvedValue([
        staffRecord({ status: StaffUserStatus.DISABLED }),
        staffRecord({ id: 'staff-2', restaurantId: 'restaurant-2' }),
      ]);

      const error = await caught(
        service.getCurrentUser({
          sub: 'auth-1',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-1',
          restaurantId: 'restaurant-1',
        }),
      );

      expect(disabledCode(error).code).toBe('ACCOUNT_DISABLED');
    });
  });
});
