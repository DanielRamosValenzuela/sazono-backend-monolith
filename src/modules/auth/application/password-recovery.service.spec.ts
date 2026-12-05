import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { MailConfigService } from '../../mail/application/mail-config.service';
import type { MailService } from '../../mail/application/mail.service';
import type { LoginAttemptsService } from './login-attempts.service';
import { SessionRevokeReason } from './refresh-session.constants';
import type { RefreshSessionService } from './refresh-session.service';
import {
  EMAIL_TTL_MINUTES,
  GLOBAL_RESET_EMAILS_PER_HOUR,
  MAIL_NOT_CONFIGURED_CODE,
  PASSWORD_RESET_COMPLETED_ACTION,
  PASSWORD_RESET_REQUESTED_ACTION,
  PASSWORD_RESET_TOKEN_INVALID_CODE,
  PER_IDENTITY_PER_HOUR,
  PasswordRecoveryService,
  TOKEN_TTL_MINUTES,
} from './password-recovery.service';
import {
  PasswordRejectedError,
  type AuthProvider,
} from './ports/auth-provider.port';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const META = { ip: '203.0.113.7', userAgent: 'jest' };
const AUTH_USER_ID = 'auth-1';
const TOKEN = 'T'.repeat(43);

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function missingTable() {
  return new Prisma.PrismaClientKnownRequestError('x', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '42P01' } } },
  });
}

type Options = {
  enabled?: boolean;
  identity?: { authUserId: string; email: string | null } | null;
  staff?: Array<{ id: string; restaurantId: string }>;
  platformAdmin?: { id: string } | null;
  recentTokens?: number;
  recentEmails?: number;
  enqueueResult?: { queued: boolean };
};

function build(options: Options = {}) {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    passwordResetToken: {
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(options.recentTokens ?? 0),
    },
  };
  const prisma = {
    staffUser: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          options.staff ?? [{ id: 'staff-1', restaurantId: 'rest-1' }],
        ),
    },
    platformAdmin: {
      findFirst: jest.fn().mockResolvedValue(options.platformAdmin ?? null),
    },
    passwordResetToken: {
      count: jest.fn().mockResolvedValue(options.recentTokens ?? 0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    emailOutbox: {
      count: jest.fn().mockResolvedValue(options.recentEmails ?? 0),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ authUserId: AUTH_USER_ID }]),
    $transaction: jest.fn((callback: (client: unknown) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const mail = {
    enabled: options.enabled ?? true,
    enqueue: jest
      .fn()
      .mockResolvedValue(options.enqueueResult ?? { queued: true }),
    kick: jest.fn(),
  };
  const authProvider = {
    findUserByEmail: jest
      .fn()
      .mockResolvedValue(
        options.identity === undefined
          ? { authUserId: AUTH_USER_ID, email: 'persona@example.com' }
          : options.identity,
      ),
    getUserById: jest.fn().mockResolvedValue({
      authUserId: AUTH_USER_ID,
      email: 'persona@example.com',
    }),
    updatePassword: jest.fn().mockResolvedValue(undefined),
  };
  const loginAttempts = { clear: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const refreshSessions = {
    revokeAllForAuthUser: jest.fn().mockResolvedValue(1),
  };
  const service = new PasswordRecoveryService(
    prisma as unknown as PrismaService,
    mail as unknown as MailService,
    { uiPublicUrl: 'https://app.sazono.test' } as unknown as MailConfigService,
    authProvider as unknown as AuthProvider,
    loginAttempts as unknown as LoginAttemptsService,
    audit as unknown as AuditService,
    refreshSessions as unknown as RefreshSessionService,
  );

  return {
    service,
    prisma,
    tx,
    mail,
    authProvider,
    loginAttempts,
    audit,
    refreshSessions,
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'nextTick'] });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('PasswordRecoveryService.request', () => {
  it('answers 503 MAIL_NOT_CONFIGURED without touching the database when mail is off', async () => {
    const { service, prisma, authProvider } = build({ enabled: false });

    await expect(
      service.request({ email: 'a@b.cl' }, META),
    ).rejects.toMatchObject({
      response: { code: MAIL_NOT_CONFIGURED_CODE },
      status: 503,
    });
    expect(authProvider.findUserByEmail).not.toHaveBeenCalled();
    expect(prisma.staffUser.findMany).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.count).not.toHaveBeenCalled();
  });

  it('accepts at once without waiting for the delivery work', async () => {
    const { service, authProvider } = build();
    let release: (value: null) => void = () => undefined;
    authProvider.findUserByEmail.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    await expect(
      service.request({ email: 'persona@example.com' }, META),
    ).resolves.toEqual({ accepted: true });

    release(null);
  });

  it('never rejects when the background work fails and logs nothing personal', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, authProvider } = build();
    authProvider.findUserByEmail.mockRejectedValue(
      new Error('boom persona@example.com'),
    );

    await expect(
      service.request({ email: 'persona@example.com' }, META),
    ).resolves.toEqual({ accepted: true });
    await new Promise((resolve) => setImmediate(resolve));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'persona@example.com',
    );
  });
});

describe('PasswordRecoveryService.deliver', () => {
  it.each([
    ['an unknown identity', { identity: null }],
    [
      'an identity without email',
      { identity: { authUserId: 'x', email: null } },
    ],
    ['no active profile', { staff: [], platformAdmin: null }],
  ])('leaves no trace for %s', async (_label, options) => {
    const { service, prisma, mail } = build(options);

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mail.enqueue).not.toHaveBeenCalled();
  });

  it('filters profiles by active staff of an active restaurant', async () => {
    const { service, prisma } = build();

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(prisma.staffUser.findMany).toHaveBeenCalledWith({
      where: {
        authUserId: AUTH_USER_ID,
        status: 'ACTIVE',
        restaurant: { status: 'ACTIVE' },
      },
      select: { id: true, restaurantId: true },
    });
    expect(prisma.platformAdmin.findFirst).toHaveBeenCalledWith({
      where: { authUserId: AUTH_USER_ID, status: 'ACTIVE' },
      select: { id: true },
    });
  });

  it('stops at three tokens per identity per hour, counting under a per identity lock', async () => {
    const { service, tx, mail, audit } = build({
      recentTokens: PER_IDENTITY_PER_HOUR,
    });

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.passwordResetToken.count).toHaveBeenCalledWith({
      where: {
        authUserId: AUTH_USER_ID,
        createdAt: { gte: new Date(NOW.getTime() - 3_600_000) },
      },
    });
    expect(tx.passwordResetToken.create).not.toHaveBeenCalled();
    expect(mail.enqueue).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(mail.kick).not.toHaveBeenCalled();
  });

  it('stops at the global hourly cap of reset emails without logging personal data', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, prisma, mail } = build({
      recentEmails: GLOBAL_RESET_EMAILS_PER_HOUR,
    });

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(prisma.emailOutbox.count).toHaveBeenCalledWith({
      where: {
        template: 'PASSWORD_RESET',
        createdAt: { gte: new Date(NOW.getTime() - 3_600_000) },
      },
    });
    expect(mail.enqueue).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'persona@example.com',
    );
  });

  it('creates a hashed token, queues the email in the same transaction, audits and kicks after commit', async () => {
    const { service, prisma, tx, mail, audit } = build();
    const order: string[] = [];
    mail.enqueue.mockImplementation(() => {
      order.push('enqueue');
      return Promise.resolve({ queued: true });
    });
    mail.kick.mockImplementation(() => order.push('kick'));
    prisma.$transaction.mockImplementation(
      async (callback: (client: unknown) => Promise<unknown>) => {
        const result = await callback(tx);
        order.push('commit');

        return result;
      },
    );

    await service.deliver({ email: 'persona@example.com', locale: 'en' }, META);

    const created = tx.passwordResetToken.create.mock.calls[0][0].data;
    const queued = mail.enqueue.mock.calls[0];
    const resetUrl: string = queued[0].payload.resetUrl;
    const token = resetUrl.split('#token=')[1];

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(resetUrl).toBe(
      `https://app.sazono.test/en/restablecer#token=${token}`,
    );
    expect(created.tokenHash).toBe(sha256(token));
    expect(created.tokenHash).not.toBe(token);
    expect(JSON.stringify(created)).not.toContain(token);
    expect(created.authUserId).toBe(AUTH_USER_ID);
    expect(created.expiresAt).toEqual(
      new Date(NOW.getTime() + TOKEN_TTL_MINUTES * 60_000),
    );
    expect(queued[0]).toMatchObject({
      template: 'PASSWORD_RESET',
      to: 'persona@example.com',
      locale: 'en',
      payload: { expiresMinutes: TOKEN_TTL_MINUTES },
      expiresAt: new Date(NOW.getTime() + EMAIL_TTL_MINUTES * 60_000),
    });
    expect(queued[1]).toBe(tx);
    expect(audit.record).toHaveBeenCalledWith(tx, {
      restaurantId: 'rest-1',
      branchId: null,
      actorStaffUserId: 'staff-1',
      actorRole: null,
      action: PASSWORD_RESET_REQUESTED_ACTION,
      entityType: 'StaffUser',
      entityId: 'staff-1',
      after: { via: 'EMAIL' },
      ip: META.ip,
      userAgent: META.userAgent,
    });
    expect(order).toEqual(['enqueue', 'commit', 'kick']);
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date(NOW.getTime() - 86_400_000) } },
    });
  });

  it('defaults the locale to es', async () => {
    const { service, mail } = build();

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(mail.enqueue.mock.calls[0][0].locale).toBe('es');
    expect(mail.enqueue.mock.calls[0][0].payload.resetUrl).toContain(
      '/es/restablecer#token=',
    );
  });

  it('also serves an active platform admin, auditing with no restaurant', async () => {
    const { service, tx, audit } = build({
      staff: [],
      platformAdmin: { id: 'pa-1' },
    });

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(tx.passwordResetToken.create).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record.mock.calls[0][1]).toMatchObject({
      restaurantId: null,
      actorStaffUserId: null,
      actorPlatformAdminId: 'pa-1',
      entityType: 'PlatformAdmin',
      entityId: 'pa-1',
      action: PASSWORD_RESET_REQUESTED_ACTION,
    });
  });

  it('audits every active staff profile of a shared identity', async () => {
    const { service, audit } = build({
      staff: [
        { id: 'staff-1', restaurantId: 'rest-1' },
        { id: 'staff-2', restaurantId: 'rest-2' },
      ],
    });

    await service.deliver({ email: 'persona@example.com' }, META);

    expect(audit.record).toHaveBeenCalledTimes(2);
  });

  it.each([
    { queued: false, reason: 'DISABLED' },
    { queued: false, reason: 'TABLE_MISSING' },
  ])('rolls back when the email is not queued (%j)', async (enqueueResult) => {
    const { service, mail, audit } = build({ enqueueResult });

    await expect(
      service.deliver({ email: 'persona@example.com' }, META),
    ).rejects.toThrow();
    expect(audit.record).not.toHaveBeenCalled();
    expect(mail.kick).not.toHaveBeenCalled();
  });

  it('tolerates missing tables with a single hourly warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, prisma } = build();
    prisma.$transaction.mockRejectedValue(missingTable());

    await expect(
      service.deliver({ email: 'persona@example.com' }, META),
    ).resolves.toBeUndefined();
    await expect(
      service.deliver({ email: 'persona@example.com' }, META),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rethrows unexpected failures', async () => {
    const { service, prisma } = build();
    prisma.emailOutbox.count.mockRejectedValue(new Error('db down'));

    await expect(
      service.deliver({ email: 'persona@example.com' }, META),
    ).rejects.toThrow('db down');
  });
});

describe('PasswordRecoveryService.reset', () => {
  const dto = { token: TOKEN, newPassword: 'NuevaClave-123' };

  it('consumes the token atomically by hash, changes the password and finishes the cleanup', async () => {
    const {
      service,
      prisma,
      authProvider,
      loginAttempts,
      audit,
      refreshSessions,
    } = build({
      staff: [{ id: 'staff-1', restaurantId: 'rest-1' }],
      platformAdmin: { id: 'pa-1' },
    });

    await expect(service.reset(dto, META)).resolves.toEqual({ reset: true });

    const statement = prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql;

    expect(statement.sql).toContain('SET used_at = now()');
    expect(statement.sql).toContain('used_at IS NULL');
    expect(statement.sql).toContain('expires_at > now()');
    expect(statement.values).toEqual([sha256(TOKEN)]);
    expect(authProvider.updatePassword).toHaveBeenCalledTimes(1);
    expect(authProvider.updatePassword).toHaveBeenCalledWith(
      AUTH_USER_ID,
      'NuevaClave-123',
    );
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { authUserId: AUTH_USER_ID, usedAt: null },
      data: { usedAt: NOW },
    });
    expect(refreshSessions.revokeAllForAuthUser).toHaveBeenCalledWith(
      AUTH_USER_ID,
      SessionRevokeReason.PASSWORD_RESET,
    );
    expect(loginAttempts.clear).toHaveBeenCalledWith('persona@example.com');
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls[0]).toEqual([
      null,
      {
        restaurantId: 'rest-1',
        branchId: null,
        actorStaffUserId: 'staff-1',
        actorRole: null,
        action: PASSWORD_RESET_COMPLETED_ACTION,
        entityType: 'StaffUser',
        entityId: 'staff-1',
        after: { via: 'EMAIL' },
        ip: META.ip,
        userAgent: META.userAgent,
      },
    ]);
    expect(audit.record.mock.calls[1][1]).toMatchObject({
      restaurantId: null,
      actorPlatformAdminId: 'pa-1',
      entityType: 'PlatformAdmin',
    });
  });

  it.each([
    ['a missing, expired or used token', { rows: [] }],
    ['a token whose identity has no active profile', { staff: [] }],
  ])(
    'rejects %s with PASSWORD_RESET_TOKEN_INVALID and keeps the password',
    async (_label, setup) => {
      const { service, prisma, authProvider } = build({
        staff: (setup as Options).staff,
      });

      if ('rows' in setup) {
        prisma.$queryRaw.mockResolvedValue([]);
      }

      await expect(service.reset(dto, META)).rejects.toMatchObject({
        status: 400,
        response: { code: PASSWORD_RESET_TOKEN_INVALID_CODE },
      });
      expect(authProvider.updatePassword).not.toHaveBeenCalled();
    },
  );

  it('lets only the first of two uses of the same token win', async () => {
    const { service, prisma, authProvider } = build();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ authUserId: AUTH_USER_ID }])
      .mockResolvedValueOnce([]);

    await expect(service.reset(dto, META)).resolves.toEqual({ reset: true });
    await expect(service.reset(dto, META)).rejects.toMatchObject({
      response: { code: PASSWORD_RESET_TOKEN_INVALID_CODE },
    });
    expect(authProvider.updatePassword).toHaveBeenCalledTimes(1);
  });

  it('restores the token and answers PASSWORD_REJECTED when the provider rejects the password', async () => {
    const {
      service,
      prisma,
      authProvider,
      loginAttempts,
      audit,
      refreshSessions,
    } = build();
    authProvider.updatePassword.mockRejectedValue(
      new PasswordRejectedError('x'),
    );

    await expect(service.reset(dto, META)).rejects.toMatchObject({
      status: 400,
      response: { code: 'PASSWORD_REJECTED' },
    });
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: sha256(TOKEN) },
      data: { usedAt: null },
    });
    expect(refreshSessions.revokeAllForAuthUser).not.toHaveBeenCalled();
    expect(loginAttempts.clear).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('restores the token and rethrows an unexpected provider error', async () => {
    const { service, prisma, authProvider } = build();
    authProvider.updatePassword.mockRejectedValue(new Error('supabase down'));

    await expect(service.reset(dto, META)).rejects.toThrow('supabase down');
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: sha256(TOKEN) },
      data: { usedAt: null },
    });
  });

  it('still answers 200 when the audit or the cleanup fail after the password changed', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { service, prisma, loginAttempts, audit, refreshSessions } = build();
    refreshSessions.revokeAllForAuthUser.mockRejectedValue(new Error('db'));
    audit.record.mockRejectedValue(new Error('audit down'));
    prisma.passwordResetToken.updateMany.mockRejectedValue(new Error('db'));
    loginAttempts.clear.mockRejectedValue(new Error('cache'));

    await expect(service.reset(dto, META)).resolves.toEqual({ reset: true });
  });

  it('answers PASSWORD_RESET_TOKEN_INVALID when the tables are missing', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, prisma, authProvider } = build();
    prisma.$queryRaw.mockRejectedValue(missingTable());

    await expect(service.reset(dto, META)).rejects.toMatchObject({
      response: { code: PASSWORD_RESET_TOKEN_INVALID_CODE },
    });
    expect(authProvider.updatePassword).not.toHaveBeenCalled();
  });

  it('rethrows other database failures when consuming the token', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockRejectedValue(new Error('db down'));

    await expect(service.reset(dto, META)).rejects.toThrow('db down');
  });

  it('never logs the token, the link or the password', async () => {
    const spies = [
      jest.spyOn(Logger.prototype, 'log').mockImplementation(),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
      jest.spyOn(Logger.prototype, 'error').mockImplementation(),
    ];
    const { service, audit, authProvider } = build();
    audit.record.mockRejectedValue(new Error('x'));
    await service
      .deliver({ email: 'persona@example.com' }, META)
      .catch(() => undefined);
    authProvider.updatePassword.mockRejectedValue(new Error('x'));
    await expect(service.reset(dto, META)).rejects.toThrow();

    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));

    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('NuevaClave-123');
    expect(logged).not.toContain('restablecer');
    expect(logged).not.toContain('persona@example.com');
  });
});
