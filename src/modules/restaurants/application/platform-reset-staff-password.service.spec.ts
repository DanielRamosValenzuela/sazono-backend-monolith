import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import { redactAuditPayload } from '../../../common/audit/audit-redaction';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { LoginAttemptsService } from '../../auth/application/login-attempts.service';
import {
  PasswordRejectedError,
  type AuthProvider,
} from '../../auth/application/ports/auth-provider.port';
import type { RefreshSessionService } from '../../auth/application/refresh-session.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { MailService } from '../../mail/application/mail.service';
import { PlatformResetStaffPasswordService } from './platform-reset-staff-password.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const STAFF_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const REASON = 'La admin perdió su correo; verificada por videollamada.';

describe('PlatformResetStaffPasswordService', () => {
  const staffFindFirst = jest.fn();
  const staffCount = jest.fn();
  const platformCount = jest.fn();
  const platformFindFirst = jest.fn();
  const tokensUpdateMany = jest.fn();
  const prisma = {
    staffUser: { findFirst: staffFindFirst, count: staffCount },
    platformAdmin: { findFirst: platformFindFirst, count: platformCount },
    passwordResetToken: { updateMany: tokensUpdateMany },
  } as unknown as PrismaService;

  const record = jest.fn();
  const auditService = { record } as unknown as AuditService;
  const clear = jest.fn();
  const loginAttempts = { clear } as unknown as LoginAttemptsService;
  const getUserById = jest.fn();
  const updatePassword = jest.fn();
  const authProvider = {
    getUserById,
    updatePassword,
  } as unknown as AuthProvider;
  const revokeAllForAuthUser = jest.fn();
  const refreshSessions = {
    revokeAllForAuthUser,
  } as unknown as RefreshSessionService;
  const enqueue = jest.fn();
  const mail = { enqueue } as unknown as MailService;

  const authUser = {
    sub: 'auth-owner',
    profileType: LoginProfileType.PLATFORM_ADMIN,
    profileId: 'platform-owner-1',
  };
  const meta = { ip: '203.0.113.9', userAgent: 'jest' };
  const dto = { reason: REASON, confirmEmail: '  ANA@Resto.cl ' };

  let service: PlatformResetStaffPasswordService;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let logError: jest.SpyInstance;

  const run = () =>
    service.execute(authUser, RESTAURANT_ID, STAFF_ID, dto, meta);
  const failure = (): Promise<unknown> =>
    run().then(
      () => undefined,
      (error: unknown) => error,
    );
  const codeOf = (error: unknown) =>
    (error as { getResponse: () => { code?: string } }).getResponse().code;

  beforeEach(() => {
    jest.clearAllMocks();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    platformFindFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });
    staffFindFirst.mockResolvedValue({
      id: STAFF_ID,
      authUserId: 'auth-staff-1',
      status: 'ACTIVE',
    });
    staffCount.mockResolvedValue(0);
    platformCount.mockResolvedValue(0);
    getUserById.mockResolvedValue({
      authUserId: 'auth-staff-1',
      email: 'ana@resto.cl',
    });
    updatePassword.mockResolvedValue(undefined);
    revokeAllForAuthUser.mockResolvedValue(1);
    tokensUpdateMany.mockResolvedValue({ count: 1 });
    clear.mockResolvedValue(undefined);
    record.mockResolvedValue(undefined);
    enqueue.mockResolvedValue({ queued: true });
    service = new PlatformResetStaffPasswordService(
      prisma,
      auditService,
      loginAttempts,
      authProvider,
      refreshSessions,
      mail,
    );
  });

  afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
    logError.mockRestore();
  });

  it('sets a generated temporary password and returns it once with the real email', async () => {
    const result = await run();

    expect(staffFindFirst).toHaveBeenCalledWith({
      where: { id: STAFF_ID, restaurantId: RESTAURANT_ID },
      select: { id: true, authUserId: true, status: true },
    });
    expect(updatePassword).toHaveBeenCalledTimes(1);

    const [authUserId, password] = updatePassword.mock.calls[0] as [
      string,
      string,
    ];

    expect(authUserId).toBe('auth-staff-1');
    expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
    expect(result).toEqual({
      staffUserId: STAFF_ID,
      email: 'ana@resto.cl',
      temporaryPassword: password,
    });
  });

  it('audits first, then changes the password, revokes every session with PASSWORD_RESET, voids the pending recovery links and clears the login lockout', async () => {
    const order: string[] = [];

    updatePassword.mockImplementation(() => {
      order.push('updatePassword');
      return Promise.resolve();
    });
    revokeAllForAuthUser.mockImplementation(() => {
      order.push('revoke');
      return Promise.resolve(2);
    });
    tokensUpdateMany.mockImplementation(() => {
      order.push('tokens');
      return Promise.resolve({ count: 1 });
    });
    clear.mockImplementation(() => {
      order.push('clear');
      return Promise.resolve();
    });
    record.mockImplementation(() => {
      order.push('audit');
      return Promise.resolve();
    });

    await run();

    expect(revokeAllForAuthUser).toHaveBeenCalledWith(
      'auth-staff-1',
      'PASSWORD_RESET',
    );
    expect(tokensUpdateMany).toHaveBeenCalledWith({
      where: { authUserId: 'auth-staff-1', usedAt: null },
      data: { usedAt: expect.any(Date) as Date },
    });
    expect(clear).toHaveBeenCalledWith('ana@resto.cl');
    expect(order).toEqual([
      'audit',
      'updatePassword',
      'revoke',
      'tokens',
      'clear',
    ]);
  });

  it.each([
    [
      'the recovery links cannot be voided',
      () => tokensUpdateMany.mockRejectedValue(new Error('db down')),
    ],
    [
      'the login lockout cannot be cleared',
      () => clear.mockRejectedValue(new Error('cache down')),
    ],
  ])('still returns the password when %s', async (_, arrange) => {
    arrange();

    await expect(run()).resolves.toMatchObject({ staffUserId: STAFF_ID });
    expect(logError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logError.mock.calls)).not.toContain('down');
  });

  it('records a fail closed platform audit row with the reason, actor and request origin', async () => {
    await run();

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      null,
      {
        restaurantId: RESTAURANT_ID,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: 'platform-owner-1',
        actorRole: null,
        action: 'PLATFORM_STAFF_PASSWORD_RESET',
        entityType: 'StaffUser',
        entityId: STAFF_ID,
        after: { method: 'TEMPORARY_PASSWORD' },
        reason: REASON,
        ip: '203.0.113.9',
        userAgent: 'jest',
      },
      { failClosed: true },
    );
  });

  it('never puts the password or the email in the audit input, in the redacted audit payload or in the logs', async () => {
    const { temporaryPassword } = await run();
    const audited = JSON.stringify(record.mock.calls);
    const redacted = JSON.stringify([
      redactAuditPayload(
        (record.mock.calls[0] as [null, { after: unknown }])[1].after,
      ),
    ]);
    const logged = JSON.stringify([log.mock.calls, warn.mock.calls]);

    for (const text of [audited, redacted, logged]) {
      expect(text).not.toContain(temporaryPassword);
      expect(text).not.toContain('ana@resto.cl');
      expect(text).not.toContain('resto.cl');
    }
  });

  it('logs the security event with ids only', async () => {
    await run();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({
      event: 'platform.staff.password_reset',
      platformAdminId: 'platform-owner-1',
      restaurantId: RESTAURANT_ID,
      staffUserId: STAFF_ID,
    });
  });

  it('queues a notice to the mailbox without any credential', async () => {
    const { temporaryPassword } = await run();

    expect(enqueue).toHaveBeenCalledTimes(1);

    const [input] = enqueue.mock.calls[0] as [Record<string, unknown>];

    expect(input).toMatchObject({
      template: 'PLATFORM_PASSWORD_RESET_NOTICE',
      to: 'ana@resto.cl',
      locale: 'es',
      payload: {},
    });
    expect(JSON.stringify(input)).not.toContain(temporaryPassword);
  });

  it.each([
    ['rejects', () => enqueue.mockRejectedValue(new Error('smtp down'))],
    [
      'reports it was not queued',
      () => enqueue.mockResolvedValue({ queued: false, reason: 'DISABLED' }),
    ],
  ])('still succeeds when the notice %s', async (_, arrange) => {
    arrange();

    await expect(run()).resolves.toMatchObject({ staffUserId: STAFF_ID });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('smtp down');
  });

  it('accepts the confirmation without caring about case or spaces', async () => {
    getUserById.mockResolvedValue({
      authUserId: 'auth-staff-1',
      email: 'Ana@Resto.CL',
    });

    await expect(run()).resolves.toMatchObject({ email: 'Ana@Resto.CL' });
  });

  it.each([
    [
      'SUPPORT',
      { status: PlatformAdminStatus.ACTIVE, role: PlatformRole.SUPPORT },
    ],
    [
      'a disabled owner',
      { status: PlatformAdminStatus.DISABLED, role: PlatformRole.OWNER },
    ],
    ['a missing platform profile', null],
  ])(
    'rechecks the owner in the database and rejects %s before touching anything',
    async (_, admin) => {
      platformFindFirst.mockResolvedValue(admin);

      const error = await failure();

      expect(error).toBeInstanceOf(ForbiddenException);
      expect(codeOf(error)).toBe('PLATFORM_OWNER_REQUIRED');
      expect(platformFindFirst).toHaveBeenCalledWith({
        where: { id: 'platform-owner-1', authUserId: 'auth-owner' },
        select: { status: true, role: true },
      });
      expect(staffFindFirst).not.toHaveBeenCalled();
      expect(updatePassword).not.toHaveBeenCalled();
    },
  );

  it('answers 404 when the staff user does not belong to that restaurant', async () => {
    staffFindFirst.mockResolvedValue(null);

    const error = await failure();

    expect(error).toBeInstanceOf(NotFoundException);
    expect(codeOf(error)).toBe('STAFF_USER_NOT_FOUND');
    expect(getUserById).not.toHaveBeenCalled();
    expect(updatePassword).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it.each(['INVITED', 'DISABLED'])(
    'rejects a %s user with STAFF_RESET_USER_INACTIVE',
    async (status) => {
      staffFindFirst.mockResolvedValue({
        id: STAFF_ID,
        authUserId: 'auth-staff-1',
        status,
      });

      const error = await failure();

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('STAFF_RESET_USER_INACTIVE');
      expect(updatePassword).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['another restaurant', 1, 0],
    ['a platform admin profile', 0, 1],
  ])(
    'rejects an identity shared with %s with STAFF_IDENTITY_SHARED and never reads the email',
    async (_, staff, platform) => {
      staffCount.mockResolvedValue(staff);
      platformCount.mockResolvedValue(platform);

      const error = await failure();

      expect(error).toBeInstanceOf(ConflictException);
      expect(codeOf(error)).toBe('STAFF_IDENTITY_SHARED');
      expect(staffCount).toHaveBeenCalledWith({
        where: {
          authUserId: 'auth-staff-1',
          restaurantId: { not: RESTAURANT_ID },
        },
      });
      expect(platformCount).toHaveBeenCalledWith({
        where: { authUserId: 'auth-staff-1' },
      });
      expect(getUserById).not.toHaveBeenCalled();
      expect(updatePassword).not.toHaveBeenCalled();
      expect(revokeAllForAuthUser).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'a different email',
      { authUserId: 'auth-staff-1', email: 'otra@resto.cl' },
    ],
    ['an identity without email', { authUserId: 'auth-staff-1', email: null }],
    ['a missing identity', null],
  ])(
    'rejects the confirmation with %s and changes nothing',
    async (_, identity) => {
      getUserById.mockResolvedValue(identity);

      const error = await failure();

      expect(error).toBeInstanceOf(BadRequestException);
      expect(codeOf(error)).toBe('STAFF_RESET_EMAIL_MISMATCH');
      expect(JSON.stringify(error)).not.toContain('otra@resto.cl');
      expect(updatePassword).not.toHaveBeenCalled();
      expect(revokeAllForAuthUser).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it('maps a rejected password to PASSWORD_REJECTED, leaving the attempt audited, without revoking or notifying', async () => {
    updatePassword.mockRejectedValue(new PasswordRejectedError('weak'));

    const error = await failure();

    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('PASSWORD_REJECTED');
    expect(record).toHaveBeenCalledTimes(1);
    expect(revokeAllForAuthUser).not.toHaveBeenCalled();
    expect(tokensUpdateMany).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rethrows an unexpected identity provider failure untouched', async () => {
    const outage = new Error('auth down');

    updatePassword.mockRejectedValue(outage);

    await expect(run()).rejects.toBe(outage);
    expect(record).toHaveBeenCalledTimes(1);
    expect(revokeAllForAuthUser).not.toHaveBeenCalled();
  });

  it('fails the request before touching the account when the audit row cannot be written', async () => {
    const outage = new Error('audit down');

    record.mockRejectedValue(outage);

    await expect(run()).rejects.toBe(outage);
    expect(updatePassword).not.toHaveBeenCalled();
    expect(revokeAllForAuthUser).not.toHaveBeenCalled();
    expect(tokensUpdateMany).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
