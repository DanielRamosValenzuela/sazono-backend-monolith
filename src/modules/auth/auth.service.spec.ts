import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import {
  BranchStatus,
  PlatformAdminStatus,
  RestaurantStatus,
  StaffUserStatus,
} from '@prisma/client';
import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { AuthService, PIN_SALT_ROUNDS } from './auth.service';
import { LoginProfileType } from './dto/login.dto';
import type { LoginAttemptsService } from './application/login-attempts.service';
import { PasswordRejectedError } from './application/ports/auth-provider.port';
import type { AuthProvider } from './application/ports/auth-provider.port';
import type { RefreshSessionService } from './application/refresh-session.service';

const reserveAttemptMock = jest.fn().mockResolvedValue(undefined);
const clearAttemptsMock = jest.fn().mockResolvedValue(undefined);
const releaseAttemptMock = jest.fn().mockResolvedValue(undefined);
const loginAttempts = {
  reserve: reserveAttemptMock,
  clear: clearAttemptsMock,
  release: releaseAttemptMock,
} as unknown as LoginAttemptsService;
const auditRecordMock = jest.fn().mockResolvedValue(undefined);
const auditService = { record: auditRecordMock } as unknown as AuditService;
const sessions = {
  isAvailable: jest.fn().mockResolvedValue(false),
  register: jest.fn().mockResolvedValue(undefined),
  rotate: jest.fn().mockResolvedValue(true),
  rejectRotation: jest.fn(),
  revokeFamily: jest.fn().mockResolvedValue(undefined),
  revokeAllForAuthUser: jest.fn().mockResolvedValue(0),
  assertFamilyActive: jest.fn().mockResolvedValue(undefined),
  purgeExpired: jest.fn().mockResolvedValue(undefined),
} as unknown as RefreshSessionService;

describe('AuthService.login', () => {
  const signInWithPasswordMock = jest.fn();
  const authProvider = {
    signInWithPassword: signInWithPasswordMock,
  } as unknown as AuthProvider;

  const restaurantFindUniqueMock = jest.fn();
  const platformAdminFindManyMock = jest.fn().mockResolvedValue([]);
  const staffUserFindManyMock = jest.fn().mockResolvedValue([]);

  const prisma = {
    restaurant: {
      findUnique: restaurantFindUniqueMock,
    },
    platformAdmin: {
      findMany: platformAdminFindManyMock,
    },
    staffUser: {
      findMany: staffUserFindManyMock,
    },
  } as unknown as PrismaService;

  const signAsyncMock = jest.fn().mockResolvedValue('signed-jwt');
  const decodeMock = jest.fn().mockReturnValue({ exp: 1_784_019_600 });
  const jwtService = {
    signAsync: signAsyncMock,
    decode: decodeMock,
  } as unknown as JwtService;
  const configService = {
    get: jest.fn().mockReturnValue('8h'),
  } as unknown as ConfigService;

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    platformAdminFindManyMock.mockResolvedValue([]);
    staffUserFindManyMock.mockResolvedValue([]);
    signAsyncMock.mockResolvedValue('signed-jwt');
    decodeMock.mockReturnValue({ exp: 1_784_019_600 });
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

  it('answers 401 for wrong credentials and keeps the failed attempt counted', async () => {
    signInWithPasswordMock.mockResolvedValue(null);

    await expect(
      service.login({ email: 'mesero@resto.cl', password: 'wrong-password' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(releaseAttemptMock).not.toHaveBeenCalled();
  });

  it('lets a provider outage through as 503 and gives the attempt back so the account does not lock', async () => {
    signInWithPasswordMock.mockRejectedValue(new ServiceUnavailableException());

    await expect(
      service.login({ email: 'mesero@resto.cl', password: 'Password123!' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(reserveAttemptMock).toHaveBeenCalledWith('mesero@resto.cl');
    expect(releaseAttemptMock).toHaveBeenCalledWith('mesero@resto.cl');
    expect(clearAttemptsMock).not.toHaveBeenCalled();
  });

  it('rejects with a generic error when the restaurant slug does not exist', async () => {
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'mesero@resto.cl',
    });
    restaurantFindUniqueMock.mockResolvedValue(null);

    await expect(
      service.login({
        email: 'mesero@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
        restaurantSlug: 'no-existe',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'INVALID_CREDENTIALS',
        message: 'Credenciales inválidas.',
      },
    });
    expect(staffUserFindManyMock).not.toHaveBeenCalled();
  });

  it('rejects when the credentials belong to a different restaurant than the slug', async () => {
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'mesero@resto.cl',
    });
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-target' });
    staffUserFindManyMock.mockResolvedValue([
      {
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-other',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        restaurant: {
          status: RestaurantStatus.ACTIVE,
          _count: { branches: 1 },
        },
        branchRoles: [],
      },
    ]);

    await expect(
      service.login({
        email: 'mesero@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
        restaurantSlug: 'mi-restaurante',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('logs in when the credentials belong to the restaurant matching the slug', async () => {
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'mesero@resto.cl',
    });
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-target' });
    staffUserFindManyMock.mockResolvedValue([
      {
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-target',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        pinHash: null,
        restaurant: {
          status: RestaurantStatus.ACTIVE,
          slug: 'mi-restaurante',
          _count: { branches: 1 },
        },
        branchRoles: [],
      },
    ]);

    const result = await service.login({
      email: 'mesero@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.STAFF,
      restaurantSlug: 'mi-restaurante',
    });

    expect(result.user.restaurantSlug).toBe('mi-restaurante');
    expect(result.accessToken).toBe('signed-jwt');
    expect(result.expiresIn).toBe('8h');
    expect(result.expiresAt).toBe('2026-07-14T09:00:00.000Z');
    expect(result.user.restaurantId).toBe('restaurant-target');
    expect(result.user.hasPin).toBe(false);
    expect(signAsyncMock.mock.calls[0][0]).toEqual({
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-target',
      pwdAt: expect.any(Number),
    });
  });

  describe('isRestaurantOwner in the staff profile', () => {
    const profileWith = (
      roles: Array<{ branchId: string; role: string }>,
      branchCount: number,
      inactiveBranchIds: string[] = [],
    ) => {
      signInWithPasswordMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: 'admin@resto.cl',
      });
      restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-target' });
      staffUserFindManyMock.mockResolvedValue([
        {
          id: 'staff-1',
          authUserId: 'auth-1',
          restaurantId: 'restaurant-target',
          firstName: 'Ana',
          lastName: 'Diaz',
          status: StaffUserStatus.ACTIVE,
          pinHash: null,
          restaurant: {
            status: RestaurantStatus.ACTIVE,
            _count: { branches: branchCount },
          },
          branchRoles: roles.map((branchRole) => ({
            ...branchRole,
            status: 'ACTIVE',
            branch: {
              name: branchRole.branchId,
              status: inactiveBranchIds.includes(branchRole.branchId)
                ? 'INACTIVE'
                : 'ACTIVE',
            },
          })),
        },
      ]);

      return service.login({
        email: 'admin@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
        restaurantSlug: 'mi-restaurante',
      });
    };

    it('is true for an ADMIN of every branch', async () => {
      const result = await profileWith(
        [
          { branchId: 'b1', role: 'ADMIN' },
          { branchId: 'b1', role: 'CASHIER' },
          { branchId: 'b2', role: 'ADMIN' },
        ],
        2,
      );

      expect(result.user.isRestaurantOwner).toBe(true);
    });

    it('is false for an ADMIN of only one of two branches', async () => {
      const result = await profileWith(
        [
          { branchId: 'b1', role: 'ADMIN' },
          { branchId: 'b2', role: 'WAITER' },
        ],
        2,
      );

      expect(result.user.isRestaurantOwner).toBe(false);
    });

    it('is false for staff without roles', async () => {
      const result = await profileWith([], 0);

      expect(result.user.isRestaurantOwner).toBe(false);
    });

    it('ignores INACTIVE branches where the user has no role', async () => {
      const result = await profileWith([{ branchId: 'b1', role: 'ADMIN' }], 1);

      expect(result.user.isRestaurantOwner).toBe(true);
    });

    it('ignores INACTIVE branches the user administers', async () => {
      const result = await profileWith(
        [
          { branchId: 'b1', role: 'ADMIN' },
          { branchId: 'b2', role: 'ADMIN' },
        ],
        1,
        ['b2'],
      );

      expect(result.user.isRestaurantOwner).toBe(true);
    });

    it('is false when an ACTIVE branch is not administered', async () => {
      const result = await profileWith(
        [
          { branchId: 'b1', role: 'ADMIN' },
          { branchId: 'b2', role: 'ADMIN' },
        ],
        2,
        ['b2'],
      );

      expect(result.user.isRestaurantOwner).toBe(false);
    });
  });

  it('looks the restaurant slug up in lowercase', async () => {
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'mesero@resto.cl',
    });
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-target' });
    staffUserFindManyMock.mockResolvedValue([
      {
        id: 'staff-1',
        authUserId: 'auth-1',
        restaurantId: 'restaurant-target',
        firstName: 'Ana',
        lastName: 'Diaz',
        status: StaffUserStatus.ACTIVE,
        pinHash: null,
        restaurant: {
          status: RestaurantStatus.ACTIVE,
          _count: { branches: 1 },
        },
        branchRoles: [],
      },
    ]);

    await service.login({
      email: 'mesero@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.STAFF,
      restaurantSlug: ' Mi-Restaurante ',
    });

    expect(restaurantFindUniqueMock).toHaveBeenCalledWith({
      where: { slug: 'mi-restaurante' },
      select: { id: true },
    });
  });

  it('logs in platform admin without needing a restaurant slug', async () => {
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-admin',
      email: 'admin@sazono.cl',
    });
    platformAdminFindManyMock.mockResolvedValue([
      {
        id: 'platform-1',
        authUserId: 'auth-admin',
        firstName: 'Plat',
        lastName: 'Form',
        status: PlatformAdminStatus.ACTIVE,
      },
    ]);

    const result = await service.login({
      email: 'admin@sazono.cl',
      password: 'Password123!',
      profileType: LoginProfileType.PLATFORM_ADMIN,
    });

    expect(restaurantFindUniqueMock).not.toHaveBeenCalled();
    expect(result.user.profileType).toBe(LoginProfileType.PLATFORM_ADMIN);
    expect(result.expiresAt).toBe('2026-07-14T09:00:00.000Z');
  });
});

describe('AuthService PIN login', () => {
  const getUserByIdMock = jest.fn();
  const authProvider = {
    getUserById: getUserByIdMock,
  } as unknown as AuthProvider;

  const staffUserFindUniqueMock = jest.fn();
  const staffUserUpdateMock = jest.fn().mockResolvedValue({});
  const reserved = (attempts: number, lockedUntil: Date | null = null) => [
    { attempts, locked_until: lockedUntil },
  ];
  const queryRawMock = jest.fn().mockResolvedValue(reserved(1));

  const prisma = {
    staffUser: {
      findUnique: staffUserFindUniqueMock,
      update: staffUserUpdateMock,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: queryRawMock,
  } as unknown as PrismaService;

  const signAsyncMock = jest.fn().mockResolvedValue('signed-jwt');
  const decodeMock = jest.fn().mockReturnValue({ exp: 1_784_019_600 });
  const jwtService = {
    signAsync: signAsyncMock,
    decode: decodeMock,
  } as unknown as JwtService;
  const configService = {
    get: jest.fn().mockReturnValue('8h'),
  } as unknown as ConfigService;

  let service: AuthService;

  const basePinHash = bcrypt.hashSync('1234', 10);
  const baseStaffUser = {
    id: 'staff-1',
    authUserId: 'auth-1',
    restaurantId: 'restaurant-1',
    firstName: 'Ana',
    lastName: 'Diaz',
    status: StaffUserStatus.ACTIVE,
    restaurant: { status: RestaurantStatus.ACTIVE, _count: { branches: 1 } },
    pinHash: basePinHash,
    pinFailedAttempts: 0,
    pinLockedUntil: null as Date | null,
    approvalPinFailedAttempts: 0,
    approvalPinLockedUntil: null as Date | null,
    branchRoles: [],
  };

  const sqlText = (call: unknown[]) =>
    (call[0] as { strings: string[] }).strings.join('?');

  beforeEach(() => {
    jest.clearAllMocks();
    staffUserUpdateMock.mockResolvedValue({});
    signAsyncMock.mockResolvedValue('signed-jwt');
    decodeMock.mockReturnValue({ exp: 1_784_019_600 });
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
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

  it('logs in with a correct PIN and resets the failed-attempts counter', async () => {
    staffUserFindUniqueMock.mockResolvedValue({ ...baseStaffUser });

    const result = await service.loginWithPin({
      staffUserId: 'staff-1',
      pin: '1234',
    });

    expect(result.accessToken).toBe('signed-jwt');
    expect(result.user.profileType).toBe(LoginProfileType.STAFF);
    expect(staffUserUpdateMock).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { pinFailedAttempts: 0, pinLockedUntil: null },
    });
  });

  it('rejects an incorrect PIN with one atomic increment statement', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinFailedAttempts: 2,
    });

    await expect(
      service.loginWithPin({ staffUserId: 'staff-1', pin: '0000' }),
    ).rejects.toMatchObject({ response: { code: 'PIN_INVALID' } });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    const sql = sqlText(queryRawMock.mock.calls[0] as unknown[]);
    expect(sql).toContain('UPDATE staff_users SET');
    expect(sql).toContain('pin_failed_attempts + 1');
    expect(sql).not.toContain('approval_pin');
    expect(staffUserUpdateMock).not.toHaveBeenCalled();
  });

  it('emits one incremental statement per failure regardless of the value read', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinFailedAttempts: 4,
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(
        service.loginWithPin({ staffUserId: 'staff-1', pin: '0000' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }

    expect(queryRawMock).toHaveBeenCalledTimes(3);
    for (const call of queryRawMock.mock.calls) {
      expect(sqlText(call as unknown[])).toContain('pin_failed_attempts + 1');
    }
  });

  it('rejects while the PIN is locked, without checking the PIN itself', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinLockedUntil: new Date(Date.now() + 60_000),
    });

    await expect(
      service.loginWithPin({ staffUserId: 'staff-1', pin: '1234' }),
    ).rejects.toMatchObject({
      response: {
        code: 'PIN_LOCKED',
        retryAfterSeconds: expect.any(Number) as unknown,
      },
    });

    expect(staffUserUpdateMock).not.toHaveBeenCalled();
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it('tells how long the PIN stays locked, capped at the lockout duration', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinLockedUntil: new Date(Date.now() + 90_000),
    });

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '1234' })
      .catch((caught: unknown) => caught);

    const seconds = (error as { response: { retryAfterSeconds: number } })
      .response.retryAfterSeconds;

    expect(seconds).toBeGreaterThanOrEqual(89);
    expect(seconds).toBeLessThanOrEqual(90);
  });

  it('tells how many attempts are left after a wrong PIN', async () => {
    staffUserFindUniqueMock.mockResolvedValue({ ...baseStaffUser });
    queryRawMock.mockResolvedValueOnce(reserved(2));

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '0000' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'PIN_INVALID',
      attemptsRemaining: 3,
    });
  });

  it('answers PIN_LOCKED with the lock data on the attempt that trips the lock', async () => {
    staffUserFindUniqueMock.mockResolvedValue({ ...baseStaffUser });
    const lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    queryRawMock.mockResolvedValueOnce(reserved(0, lockedUntil));

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '0000' })
      .catch((caught: unknown) => caught);

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'PIN_LOCKED',
      attemptsRemaining: 0,
      lockedUntil: lockedUntil.toISOString(),
      retryAfterSeconds: expect.any(Number) as unknown,
    });
  });

  it('adds lockedUntil and attemptsRemaining to the answer for an already locked PIN', async () => {
    const lockedUntil = new Date(Date.now() + 60_000);
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinLockedUntil: lockedUntil,
    });

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '1234' })
      .catch((caught: unknown) => caught);

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'PIN_LOCKED',
      attemptsRemaining: 0,
      lockedUntil: lockedUntil.toISOString(),
    });
  });

  it('does not reveal attempts for an unknown or PIN-less user', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinHash: null,
    });

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '1234' })
      .catch((caught: unknown) => caught);

    expect((error as UnauthorizedException).getResponse()).not.toHaveProperty(
      'attemptsRemaining',
    );
  });

  it('rejects when the staff user has no PIN configured yet', async () => {
    staffUserFindUniqueMock.mockResolvedValue({
      ...baseStaffUser,
      pinHash: null,
    });

    await expect(
      service.loginWithPin({ staffUserId: 'staff-1', pin: '1234' }),
    ).rejects.toMatchObject({ response: { code: 'PIN_INVALID' } });
  });
});

describe('AuthService.verifyStaffPin', () => {
  const staffUserUpdateMock = jest.fn().mockResolvedValue({});
  const reserved = (attempts: number, lockedUntil: Date | null = null) => [
    { attempts, locked_until: lockedUntil },
  ];
  const queryRawMock = jest.fn().mockResolvedValue(reserved(1));
  const pinUpgradeMock = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = {
    staffUser: { update: staffUserUpdateMock, updateMany: pinUpgradeMock },
    $queryRaw: queryRawMock,
  } as unknown as PrismaService;
  const service = new AuthService(
    prisma,
    {} as unknown as AuthProvider,
    {} as unknown as JwtService,
    {} as unknown as ConfigService,
    loginAttempts,
    auditService,
    sessions,
  );
  const subject = {
    id: 'staff-1',
    pinHash: bcrypt.hashSync('1234', 10),
    pinFailedAttempts: 0,
    pinLockedUntil: null as Date | null,
    approvalPinFailedAttempts: 0,
    approvalPinLockedUntil: null as Date | null,
  };
  const sqlText = (call: unknown[]) =>
    (call[0] as { strings: string[] }).strings.join('?');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('resets only the approval counters on a correct approval PIN', async () => {
    await expect(
      service.verifyStaffPin(subject, '1234', 'APPROVAL'),
    ).resolves.toMatchObject({ outcome: 'OK' });

    expect(staffUserUpdateMock).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { approvalPinFailedAttempts: 0, approvalPinLockedUntil: null },
    });
  });

  it('resets only the login counters on a correct login PIN', async () => {
    await expect(
      service.verifyStaffPin(subject, '1234', 'LOGIN'),
    ).resolves.toMatchObject({ outcome: 'OK' });

    expect(staffUserUpdateMock).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { pinFailedAttempts: 0, pinLockedUntil: null },
    });
  });

  it('counts a wrong approval PIN on the approval columns only', async () => {
    await expect(
      service.verifyStaffPin(subject, '0000', 'APPROVAL'),
    ).resolves.toMatchObject({ outcome: 'INVALID' });

    const sql = sqlText(queryRawMock.mock.calls[0] as unknown[]);
    expect(sql).toContain('approval_pin_failed_attempts + 1');
    expect(sql).toContain('approval_pin_locked_until');
    expect(sql).not.toMatch(/(?<!approval_)pin_failed_attempts/);
  });

  it('issues N increments for N parallel failures that read the same state', async () => {
    await Promise.all(
      Array.from({ length: 4 }, () =>
        service.verifyStaffPin(subject, '0000', 'APPROVAL'),
      ),
    );

    expect(queryRawMock).toHaveBeenCalledTimes(4);
  });

  it('is locked per scope without comparing the PIN', async () => {
    const future = new Date(Date.now() + 60_000);

    await expect(
      service.verifyStaffPin(
        { ...subject, approvalPinLockedUntil: future },
        '1234',
        'APPROVAL',
      ),
    ).resolves.toMatchObject({ outcome: 'LOCKED' });
    await expect(
      service.verifyStaffPin(
        { ...subject, approvalPinLockedUntil: future },
        '1234',
        'LOGIN',
      ),
    ).resolves.toMatchObject({ outcome: 'OK' });
    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(sqlText(queryRawMock.mock.calls[0] as unknown[])).not.toContain(
      'approval_pin',
    );
  });

  it('reserves the attempt atomically and refuses when the database row is already locked', async () => {
    queryRawMock.mockResolvedValueOnce([]);

    await expect(
      service.verifyStaffPin(subject, '1234', 'APPROVAL'),
    ).resolves.toMatchObject({ outcome: 'LOCKED' });

    const sql = sqlText(queryRawMock.mock.calls[0] as unknown[]);
    expect(sql).toContain(
      'approval_pin_locked_until IS NULL OR approval_pin_locked_until <= now()',
    );
    expect(staffUserUpdateMock).not.toHaveBeenCalled();
  });

  it('tests at most the allowed attempts when a burst reads the same stale state', async () => {
    let remaining = 5;
    queryRawMock.mockImplementation(() => {
      if (remaining === 0) {
        return Promise.resolve([]);
      }

      remaining -= 1;
      return Promise.resolve(reserved(1));
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        service.verifyStaffPin(subject, '0000', 'APPROVAL'),
      ),
    );

    expect(
      results.filter((result) => result.outcome === 'INVALID'),
    ).toHaveLength(5);
    expect(
      results.filter((result) => result.outcome === 'LOCKED'),
    ).toHaveLength(15);
    queryRawMock.mockResolvedValue(reserved(1));
  });

  it('reports the attempts left per scope after a wrong PIN', async () => {
    queryRawMock.mockResolvedValueOnce(reserved(2));
    queryRawMock.mockResolvedValueOnce(reserved(3));

    await expect(
      service.verifyStaffPin(subject, '0000', 'LOGIN'),
    ).resolves.toEqual({ outcome: 'INVALID', attemptsRemaining: 3 });
    await expect(
      service.verifyStaffPin(subject, '0000', 'APPROVAL'),
    ).resolves.toEqual({ outcome: 'INVALID', attemptsRemaining: 17 });
  });

  it('flags the wrong attempt that trips the lock with lockedUntil and retryAfterSeconds', async () => {
    const lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    queryRawMock.mockResolvedValueOnce(reserved(0, lockedUntil));

    const result = await service.verifyStaffPin(subject, '0000', 'LOGIN');

    expect(result).toMatchObject({
      outcome: 'INVALID',
      attemptsRemaining: 0,
      lockedUntil,
    });
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(899);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(900);
  });

  it('returns the remaining lock time when the PIN was already locked', async () => {
    const lockedUntil = new Date(Date.now() + 90_000);

    const result = await service.verifyStaffPin(
      { ...subject, pinLockedUntil: lockedUntil },
      '1234',
      'LOGIN',
    );

    expect(result).toMatchObject({ outcome: 'LOCKED', lockedUntil });
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(89);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(90);
  });

  it('is invalid when the user has no PIN', async () => {
    await expect(
      service.verifyStaffPin({ ...subject, pinHash: null }, '1234', 'APPROVAL'),
    ).resolves.toMatchObject({ outcome: 'INVALID' });
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  describe('hash cost upgrade', () => {
    it('hashes new PINs at cost 12', () => {
      expect(PIN_SALT_ROUNDS).toBe(12);
    });

    it.each([
      ['cost 4', bcrypt.hashSync('1234', 4)],
      ['cost 10', bcrypt.hashSync('1234', 10)],
    ])(
      'verifies an old %s hash and re-hashes it at cost 12 guarded by the old hash',
      async (_label, oldHash) => {
        await expect(
          service.verifyStaffPin(
            { ...subject, pinHash: oldHash },
            '1234',
            'LOGIN',
          ),
        ).resolves.toEqual({ outcome: 'OK' });

        expect(pinUpgradeMock).toHaveBeenCalledTimes(1);
        const args = pinUpgradeMock.mock.calls[0][0] as {
          where: { id: string; pinHash: string };
          data: Record<string, string>;
        };
        expect(args.where).toEqual({ id: 'staff-1', pinHash: oldHash });
        expect(Object.keys(args.data)).toEqual(['pinHash']);
        expect(bcrypt.getRounds(args.data.pinHash)).toBe(PIN_SALT_ROUNDS);
        expect(bcrypt.compareSync('1234', args.data.pinHash)).toBe(true);
      },
    );

    it('also upgrades on a correct approval PIN', async () => {
      await service.verifyStaffPin(subject, '1234', 'APPROVAL');

      expect(pinUpgradeMock).toHaveBeenCalledTimes(1);
    });

    it('does not re-hash a hash that already has the current cost', async () => {
      await expect(
        service.verifyStaffPin(
          { ...subject, pinHash: bcrypt.hashSync('1234', PIN_SALT_ROUNDS) },
          '1234',
          'LOGIN',
        ),
      ).resolves.toEqual({ outcome: 'OK' });

      expect(pinUpgradeMock).not.toHaveBeenCalled();
    });

    it('does not re-hash after a wrong PIN', async () => {
      await service.verifyStaffPin(subject, '0000', 'LOGIN');

      expect(pinUpgradeMock).not.toHaveBeenCalled();
    });

    it('does not re-hash a locked or PIN-less user', async () => {
      await service.verifyStaffPin(
        { ...subject, pinLockedUntil: new Date(Date.now() + 60_000) },
        '1234',
        'LOGIN',
      );
      await service.verifyStaffPin(
        { ...subject, pinHash: null },
        '1234',
        'LOGIN',
      );

      expect(pinUpgradeMock).not.toHaveBeenCalled();
    });

    it('still lets the user in when the upgrade write fails', async () => {
      pinUpgradeMock.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.verifyStaffPin(subject, '1234', 'LOGIN'),
      ).resolves.toEqual({ outcome: 'OK' });
    });

    it('is a no-op when the PIN changed between the check and the write', async () => {
      pinUpgradeMock.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.verifyStaffPin(subject, '1234', 'LOGIN'),
      ).resolves.toEqual({ outcome: 'OK' });
    });
  });
});

describe('AuthService.setPin', () => {
  const findUniqueMock = jest.fn();
  const updateManyMock = jest.fn();
  const signInWithPasswordMock = jest.fn();
  const getUserByIdMock = jest.fn();
  const prisma = {
    staffUser: { findUnique: findUniqueMock },
    $transaction: jest.fn((callback: (tx: unknown) => Promise<unknown>) =>
      callback({ staffUser: { updateMany: updateManyMock } }),
    ),
  } as unknown as PrismaService;

  const authProvider = {
    signInWithPassword: signInWithPasswordMock,
    getUserById: getUserByIdMock,
  } as unknown as AuthProvider;
  const jwtService = {} as unknown as JwtService;
  const configService = {} as unknown as ConfigService;

  const staffPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    findUniqueMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.ACTIVE,
      pinHash: null,
    });
    updateManyMock.mockResolvedValue({ count: 1 });
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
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

  it('rejects when the authenticated profile is not staff', async () => {
    await expect(
      service.setPin(
        {
          sub: 'auth-admin',
          profileType: LoginProfileType.PLATFORM_ADMIN,
          profileId: 'platform-1',
        },
        { pin: '4827' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hashes and stores a first PIN without asking for the password and audits PIN_SET', async () => {
    await service.setPin(staffPayload, { pin: '4827' });

    const updateArgs = updateManyMock.mock.calls[0][0] as {
      where: { id: string; status: StaffUserStatus };
      data: { pinHash: string };
    };
    expect(updateArgs.where).toEqual({
      id: 'staff-1',
      status: StaffUserStatus.ACTIVE,
    });
    expect(bcrypt.compareSync('4827', updateArgs.data.pinHash)).toBe(true);
    expect(bcrypt.getRounds(updateArgs.data.pinHash)).toBe(PIN_SALT_ROUNDS);
    expect(signInWithPasswordMock).not.toHaveBeenCalled();
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'PIN_SET',
        entityId: 'staff-1',
        restaurantId: 'restaurant-1',
      }),
    );
  });

  it.each(['0000', '1111', '1234', '4321', '123456', '654321', '7890'])(
    'rejects the weak PIN %s with a stable code and writes nothing',
    async (pin) => {
      const error = await service
        .setPin(staffPayload, { pin })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'WEAK_PIN',
      });
      expect(updateManyMock).not.toHaveBeenCalled();
    },
  );

  it.each(['4827', '1357', '1212', '908172'])(
    'accepts the PIN %s',
    async (pin) => {
      await service.setPin(staffPayload, { pin });

      expect(updateManyMock).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a disabled staff user and writes nothing', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'staff-1',
      restaurantId: 'restaurant-1',
      status: StaffUserStatus.DISABLED,
      pinHash: null,
    });

    const error = await service
      .setPin(staffPayload, { pin: '4827' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      statusCode: 401,
      code: 'ACCOUNT_DISABLED',
    });
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it('refuses when the user is disabled between the read and the write', async () => {
    updateManyMock.mockResolvedValue({ count: 0 });

    const error = await service
      .setPin(staffPayload, { pin: '4827' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'ACCOUNT_DISABLED',
    });
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  describe('when a PIN already exists', () => {
    beforeEach(() => {
      findUniqueMock.mockResolvedValue({
        id: 'staff-1',
        restaurantId: 'restaurant-1',
        status: StaffUserStatus.ACTIVE,
        pinHash: bcrypt.hashSync('2580', 4),
      });
    });

    it('requires the current password', async () => {
      const error = await service
        .setPin(staffPayload, { pin: '4827' })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'CURRENT_PASSWORD_REQUIRED',
      });
      expect(updateManyMock).not.toHaveBeenCalled();
    });

    it('rejects a wrong current password, counts it toward the lockout and keeps the old PIN', async () => {
      signInWithPasswordMock.mockResolvedValue(null);

      const error = await service
        .setPin(staffPayload, { pin: '4827', currentPassword: 'wrong' })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'CURRENT_PASSWORD_INVALID',
      });
      expect(reserveAttemptMock).toHaveBeenCalledWith('ana@resto.cl');
      expect(updateManyMock).not.toHaveBeenCalled();
    });

    it('replaces the PIN with the right password, resets counters and audits PIN_CHANGED', async () => {
      await service.setPin(staffPayload, {
        pin: '4827',
        currentPassword: 'Password123!',
      });

      const updateArgs = updateManyMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data).toMatchObject({
        pinFailedAttempts: 0,
        pinLockedUntil: null,
        approvalPinFailedAttempts: 0,
        approvalPinLockedUntil: null,
      });
      expect(clearAttemptsMock).toHaveBeenCalledWith('ana@resto.cl');
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'PIN_CHANGED' }),
      );
    });

    it('accepts a token issued by a password login moments ago without asking again', async () => {
      await service.setPin(
        { ...staffPayload, pwdAt: Math.floor(Date.now() / 1000) - 60 },
        { pin: '4827' },
      );

      expect(signInWithPasswordMock).not.toHaveBeenCalled();
      expect(updateManyMock).toHaveBeenCalledTimes(1);
    });

    it('asks for the password again once the password proof is older than 10 minutes', async () => {
      await expect(
        service.setPin(
          { ...staffPayload, pwdAt: Math.floor(Date.now() / 1000) - 11 * 60 },
          { pin: '4827' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(updateManyMock).not.toHaveBeenCalled();
    });
  });
});

describe('AuthService concurrent lookups', () => {
  const signInWithPasswordMock = jest.fn();
  const getUserByIdMock = jest.fn();
  const authProvider = {
    signInWithPassword: signInWithPasswordMock,
    getUserById: getUserByIdMock,
  } as unknown as AuthProvider;

  const restaurantFindUniqueMock = jest.fn();
  const platformAdminFindManyMock = jest.fn();
  const staffUserFindManyMock = jest.fn();

  const prisma = {
    restaurant: { findUnique: restaurantFindUniqueMock },
    platformAdmin: { findMany: platformAdminFindManyMock },
    staffUser: { findMany: staffUserFindManyMock },
  } as unknown as PrismaService;

  const jwtService = {
    signAsync: jest.fn().mockResolvedValue('signed-jwt'),
    decode: jest.fn().mockReturnValue({ exp: 1_784_019_600 }),
  } as unknown as JwtService;
  const configService = {
    get: jest.fn().mockReturnValue('8h'),
  } as unknown as ConfigService;

  const staffUser = {
    id: 'staff-1',
    authUserId: 'auth-1',
    restaurantId: 'restaurant-1',
    firstName: 'Ana',
    lastName: 'Diaz',
    status: StaffUserStatus.ACTIVE,
    restaurant: { status: RestaurantStatus.ACTIVE, _count: { branches: 1 } },
    branchRoles: [],
  };

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    platformAdminFindManyMock.mockResolvedValue([]);
    staffUserFindManyMock.mockResolvedValue([staffUser]);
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

  it('looks up the restaurant slug while the sign in is still pending', async () => {
    let resolveSignIn: (value: unknown) => void = () => undefined;
    signInWithPasswordMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSignIn = resolve;
      }),
    );
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-1' });

    const pending = service.login({
      email: 'ana@resto.cl',
      password: 'Password123!',
      restaurantSlug: 'resto',
      profileType: LoginProfileType.STAFF,
    });

    await Promise.resolve();
    expect(restaurantFindUniqueMock).toHaveBeenCalledTimes(1);

    resolveSignIn({ authUserId: 'auth-1', email: 'ana@resto.cl' });
    const result = await pending;

    expect(result.user.profileId).toBe('staff-1');
  });

  it('rejects invalid credentials even when the slug lookup succeeds', async () => {
    signInWithPasswordMock.mockResolvedValue(null);
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-1' });

    await expect(
      service.login({
        email: 'ana@resto.cl',
        password: 'bad',
        restaurantSlug: 'resto',
        profileType: LoginProfileType.STAFF,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('loads the profile records while the identity lookup is pending', async () => {
    let resolveIdentity: (value: unknown) => void = () => undefined;
    getUserByIdMock.mockReturnValue(
      new Promise((resolve) => {
        resolveIdentity = resolve;
      }),
    );

    const pending = service.getCurrentUser({
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
    });

    await Promise.resolve();
    expect(staffUserFindManyMock).toHaveBeenCalledTimes(1);
    expect(platformAdminFindManyMock).toHaveBeenCalledTimes(1);

    resolveIdentity({ authUserId: 'auth-1', email: 'ana@resto.cl' });
    const profile = await pending;

    expect(profile.email).toBe('ana@resto.cl');
    expect(profile.profileId).toBe('staff-1');
  });

  it('rejects the session when the identity no longer exists', async () => {
    getUserByIdMock.mockResolvedValue(null);

    await expect(
      service.getCurrentUser({
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AuthService restaurant status, lockout and sessions', () => {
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

  const prisma = {
    restaurant: { findUnique: restaurantFindUniqueMock },
    platformAdmin: { findMany: platformAdminFindManyMock },
    staffUser: {
      findMany: staffUserFindManyMock,
      findUnique: staffUserFindUniqueMock,
      update: staffUserUpdateMock,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ attempts: 1, locked_until: null }]),
  } as unknown as PrismaService;

  const jwtService = {
    signAsync: jest.fn().mockResolvedValue('signed-jwt'),
    decode: jest.fn().mockReturnValue({ exp: 1_784_019_600 }),
  } as unknown as JwtService;
  const configService = {
    get: jest.fn().mockReturnValue('8h'),
  } as unknown as ConfigService;

  const buildStaffUser = (
    id: string,
    restaurantId: string,
    restaurantStatus: RestaurantStatus,
    branchStatus: BranchStatus = BranchStatus.ACTIVE,
  ) => ({
    id,
    authUserId: 'auth-1',
    restaurantId,
    firstName: 'Ana',
    lastName: 'Diaz',
    status: StaffUserStatus.ACTIVE,
    pinHash: bcrypt.hashSync('1234', 4),
    pinFailedAttempts: 0,
    pinLockedUntil: null,
    approvalPinFailedAttempts: 0,
    approvalPinLockedUntil: null,
    restaurant: { status: restaurantStatus, _count: { branches: 1 } },
    branchRoles: [
      {
        branchId: `branch-${id}`,
        status: 'ACTIVE',
        role: 'ADMIN',
        branch: { name: 'Centro', status: branchStatus },
      },
    ],
  });

  const staffPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    platformAdminFindManyMock.mockResolvedValue([]);
    staffUserFindManyMock.mockResolvedValue([]);
    signInWithPasswordMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
    });
    updatePasswordMock.mockResolvedValue(undefined);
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

  it('counts every password login attempt and clears the counter after valid credentials', async () => {
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.ACTIVE),
    ]);

    await service.login({
      email: 'ana@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.STAFF,
    });

    expect(reserveAttemptMock).toHaveBeenCalledWith('ana@resto.cl');
    expect(clearAttemptsMock).toHaveBeenCalledWith('ana@resto.cl');
  });

  it('keeps the counter and answers the uniform 401 for wrong credentials', async () => {
    signInWithPasswordMock.mockResolvedValue(null);

    await expect(
      service.login({
        email: 'ana@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
      }),
    ).rejects.toThrow('Credenciales inválidas.');
    expect(reserveAttemptMock).toHaveBeenCalledTimes(1);
    expect(clearAttemptsMock).not.toHaveBeenCalled();
  });

  it('does not even call the identity provider when the account is locked', async () => {
    reserveAttemptMock.mockRejectedValueOnce(
      new HttpException('locked', HttpStatus.TOO_MANY_REQUESTS),
    );

    await expect(
      service.login({
        email: 'ana@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(signInWithPasswordMock).not.toHaveBeenCalled();
  });

  it('rejects the login of a staff user whose restaurant is INACTIVE with a stable code', async () => {
    restaurantFindUniqueMock.mockResolvedValue({ id: 'restaurant-1' });
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.INACTIVE),
    ]);

    const error = await service
      .login({
        email: 'ana@resto.cl',
        password: 'Password123!',
        profileType: LoginProfileType.STAFF,
        restaurantSlug: 'resto',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'RESTAURANT_INACTIVE',
    });
  });

  it('logs into the ACTIVE restaurant when the same identity also belongs to an INACTIVE one', async () => {
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.INACTIVE),
      buildStaffUser('staff-2', 'restaurant-2', RestaurantStatus.ACTIVE),
    ]);

    const result = await service.login({
      email: 'ana@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.STAFF,
    });

    expect(result.user.profileId).toBe('staff-2');
  });

  it('still lets a platform admin in when the identity is also staff of an INACTIVE restaurant', async () => {
    platformAdminFindManyMock.mockResolvedValue([
      {
        id: 'platform-1',
        authUserId: 'auth-1',
        status: PlatformAdminStatus.ACTIVE,
        firstName: 'Root',
        lastName: 'Admin',
      },
    ]);
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.INACTIVE),
    ]);

    const result = await service.login({
      email: 'ana@resto.cl',
      password: 'Password123!',
      profileType: LoginProfileType.PLATFORM_ADMIN,
    });

    expect(result.user.profileType).toBe(LoginProfileType.PLATFORM_ADMIN);
  });

  it('rejects PIN login of a staff user whose restaurant is INACTIVE', async () => {
    staffUserFindUniqueMock.mockResolvedValue(
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.INACTIVE),
    );

    const error = await service
      .loginWithPin({ staffUserId: 'staff-1', pin: '1234' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'RESTAURANT_INACTIVE',
    });
  });

  it('answers 401 with the stable code on /auth/me and refresh for an INACTIVE restaurant', async () => {
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.INACTIVE),
    ]);

    const error = await service
      .getCurrentUser(staffPayload)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'RESTAURANT_INACTIVE',
    });
  });

  it.each([BranchStatus.ACTIVE, BranchStatus.INACTIVE])(
    'keeps %s branches in the profile with their status',
    async (branchStatus) => {
      staffUserFindManyMock.mockResolvedValue([
        buildStaffUser(
          'staff-1',
          'restaurant-1',
          RestaurantStatus.ACTIVE,
          branchStatus,
        ),
      ]);

      const profile = await service.getCurrentUser(staffPayload);

      expect(profile.branchRoles).toEqual([
        {
          branchId: 'branch-staff-1',
          branchName: 'Centro',
          role: 'ADMIN',
          branchStatus,
        },
      ]);
    },
  );

  it('rejects a token issued before the password was changed', async () => {
    staffUserFindManyMock.mockResolvedValue([
      buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.ACTIVE),
    ]);
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'ana@resto.cl',
      sessionsValidAfter: 2_000,
    });

    await expect(
      service.getCurrentUser({ ...staffPayload, iat: 1_999 }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      service.getCurrentUser({ ...staffPayload, iat: 2_000 }),
    ).resolves.toMatchObject({ profileId: 'staff-1' });
  });

  describe('changePassword', () => {
    beforeEach(() => {
      staffUserFindManyMock.mockResolvedValue([
        buildStaffUser('staff-1', 'restaurant-1', RestaurantStatus.ACTIVE),
      ]);
    });

    it('counts a wrong current password toward the lockout and does not update anything', async () => {
      signInWithPasswordMock.mockResolvedValue(null);

      const error = await service
        .changePassword(staffPayload, {
          currentPassword: 'wrong-password',
          newPassword: 'Nueva-clave-1',
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'CURRENT_PASSWORD_INVALID',
      });
      expect(reserveAttemptMock).toHaveBeenCalledWith('ana@resto.cl');
      expect(clearAttemptsMock).not.toHaveBeenCalled();
      expect(updatePasswordMock).not.toHaveBeenCalled();
    });

    it('updates the password and returns fresh tokens when the current password matches', async () => {
      const result = await service.changePassword(staffPayload, {
        currentPassword: 'Password123!',
        newPassword: 'Nueva-clave-1',
      });

      expect(updatePasswordMock).toHaveBeenCalledWith(
        'auth-1',
        'Nueva-clave-1',
      );
      expect(clearAttemptsMock).toHaveBeenCalledWith('ana@resto.cl');
      expect(result.accessToken).toBe('signed-jwt');
      expect(result.user.profileId).toBe('staff-1');
    });

    it('maps a password rejected by the provider to a stable 400', async () => {
      updatePasswordMock.mockRejectedValue(new PasswordRejectedError('same'));

      const error = await service
        .changePassword(staffPayload, {
          currentPassword: 'Password123!',
          newPassword: 'Password123!',
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'PASSWORD_REJECTED',
      });
    });

    it('lets a platform admin change the password too', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        {
          id: 'platform-1',
          authUserId: 'auth-1',
          status: PlatformAdminStatus.ACTIVE,
          firstName: 'Root',
          lastName: 'Admin',
        },
      ]);
      staffUserFindManyMock.mockResolvedValue([]);

      const result = await service.changePassword(
        {
          sub: 'auth-1',
          profileType: LoginProfileType.PLATFORM_ADMIN,
          profileId: 'platform-1',
        },
        { currentPassword: 'Password123!', newPassword: 'Nueva-clave-1' },
      );

      expect(updatePasswordMock).toHaveBeenCalledTimes(1);
      expect(result.user.profileType).toBe(LoginProfileType.PLATFORM_ADMIN);
    });
  });
});
