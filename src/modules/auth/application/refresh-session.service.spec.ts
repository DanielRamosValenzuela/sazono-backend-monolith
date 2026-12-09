import { UnauthorizedException } from '@nestjs/common';
import { Prisma as PrismaNamespace, type Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  AVAILABILITY_RETRY_MS,
  PURGE_MIN_INTERVAL_MS,
  REFRESH_REUSE_GRACE_MS,
  REVOKED_SID_MAX_ENTRIES,
  REVOKED_SID_TTL_MS,
  SessionRevokeReason,
} from './refresh-session.constants';
import { RefreshSessionService } from './refresh-session.service';

const FAMILY = '11111111-1111-4111-8111-111111111111';
const OTHER_FAMILY = '22222222-2222-4222-8222-222222222222';
const AUTH_USER = '33333333-3333-4333-8333-333333333333';
const PROFILE = '44444444-4444-4444-8444-444444444444';
const RESTAURANT = '55555555-5555-4555-8555-555555555555';
const META = { ip: '203.0.113.9', userAgent: 'jest-agent' };
const SUPPORT_SESSION = '66666666-6666-4666-8666-666666666666';
const OTHER_SUPPORT_SESSION = '77777777-7777-4777-8777-777777777777';

const missingTable = () =>
  new PrismaNamespace.PrismaClientKnownRequestError('missing', {
    code: 'P2021',
    clientVersion: 'test',
  });

type SqlMock = jest.Mock<Promise<unknown>, [Prisma.Sql]>;

function sqlOf(mock: SqlMock, call = 0): Prisma.Sql {
  return mock.mock.calls[call][0];
}

describe('RefreshSessionService', () => {
  let queryRaw: SqlMock;
  let executeRaw: SqlMock;
  let audit: { record: jest.Mock };
  let service: RefreshSessionService;

  const availableProbe = () =>
    queryRaw.mockResolvedValueOnce([{ available: true }]);

  const probeThen = (...results: unknown[]) => {
    availableProbe();
    for (const result of results) {
      queryRaw.mockResolvedValueOnce(result);
    }
  };

  const rejection = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: unknown) => error as UnauthorizedException,
    );

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-05T12:00:00.000Z'));
    queryRaw = jest.fn() as SqlMock;
    executeRaw = jest.fn() as SqlMock;
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    service = new RefreshSessionService(
      {
        $queryRaw: queryRaw,
        $executeRaw: executeRaw,
      } as unknown as PrismaService,
      audit as unknown as AuditService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('isAvailable', () => {
    it('caches true forever after the first successful probe', async () => {
      availableProbe();

      await expect(service.isAvailable()).resolves.toBe(true);
      await expect(service.isAvailable()).resolves.toBe(true);

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(sqlOf(queryRaw).sql).toContain(
        "to_regclass('public.auth_refresh_tokens')",
      );
    });

    it('caches false for the retry interval and probes again afterwards', async () => {
      queryRaw.mockResolvedValue([{ available: false }]);

      await expect(service.isAvailable()).resolves.toBe(false);
      await expect(service.isAvailable()).resolves.toBe(false);
      expect(queryRaw).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(AVAILABILITY_RETRY_MS + 1);
      queryRaw.mockResolvedValueOnce([{ available: true }]);

      await expect(service.isAvailable()).resolves.toBe(true);
      expect(queryRaw).toHaveBeenCalledTimes(2);
    });

    it('propagates a probe failure so a database outage is not mistaken for a missing table', async () => {
      queryRaw.mockRejectedValueOnce(new Error('db down'));

      await expect(service.isAvailable()).rejects.toThrow('db down');

      queryRaw.mockResolvedValueOnce([{ available: true }]);
      await expect(service.isAvailable()).resolves.toBe(true);
    });
  });

  describe('when the table does not exist', () => {
    beforeEach(() => {
      queryRaw.mockResolvedValue([{ available: false }]);
    });

    it('register, revokeFamily, revokeAllForAuthUser, assertFamilyActive and purgeExpired run no SQL', async () => {
      await service.register({
        familyId: FAMILY,
        jti: 'jti-1',
        expiresAt: new Date(),
        authUserId: AUTH_USER,
        profileType: 'staff',
        profileId: PROFILE,
        restaurantId: RESTAURANT,
        userAgent: null,
      });
      await service.revokeFamily(FAMILY, SessionRevokeReason.LOGOUT);
      await expect(
        service.revokeAllForAuthUser(AUTH_USER, SessionRevokeReason.LOGOUT_ALL),
      ).resolves.toBe(0);
      await expect(service.assertFamilyActive(FAMILY)).resolves.toBeUndefined();
      await service.purgeExpired();

      expect(executeRaw).not.toHaveBeenCalled();
      expect(queryRaw).toHaveBeenCalledTimes(2);
      expect(sqlOf(queryRaw, 1).sql).toContain('support_sessions');
    });

    it('onModuleInit does not hydrate and never throws', async () => {
      await expect(service.onModuleInit()).resolves.toBeUndefined();

      expect(queryRaw).toHaveBeenCalledTimes(1);
    });
  });

  describe('register', () => {
    it('stores only the sha256 of the jti with explicit casts', async () => {
      availableProbe();
      executeRaw.mockResolvedValueOnce(1);
      const expiresAt = new Date('2027-01-04T12:00:00.000Z');

      await service.register({
        familyId: FAMILY,
        jti: 'secret-jti',
        expiresAt,
        authUserId: AUTH_USER,
        profileType: 'staff',
        profileId: PROFILE,
        restaurantId: RESTAURANT,
        userAgent: 'Android WebView',
      });

      const statement = sqlOf(executeRaw);
      const hash = service.hashJti('secret-jti');

      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).not.toContain('secret-jti');
      expect(statement.sql).toContain('INSERT INTO auth_refresh_tokens');
      expect(statement.sql).toContain('::uuid');
      expect(statement.sql).toContain('::timestamptz');
      expect(statement.values).toEqual([
        FAMILY,
        hash,
        AUTH_USER,
        'staff',
        PROFILE,
        RESTAURANT,
        'Android WebView',
        expiresAt,
      ]);
      expect(JSON.stringify(statement.values)).not.toContain('secret-jti');
    });
  });

  describe('rotate', () => {
    it('runs one atomic statement with the presented hash, the grace, the new hash and the expiry', async () => {
      executeRaw.mockResolvedValueOnce(1);
      const newExpiresAt = new Date('2027-01-04T12:00:00.000Z');

      const rotated = await service.rotate({
        presentedJti: 'old',
        newJti: 'new',
        newExpiresAt,
      });

      const statement = sqlOf(executeRaw);

      expect(rotated).toBe(true);
      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(statement.sql).toContain('WITH consumed AS');
      expect(statement.sql).toContain('COALESCE(t.used_at, now())');
      expect(statement.sql).toContain('NOT EXISTS');
      expect(statement.values).toEqual([
        service.hashJti('old'),
        REFRESH_REUSE_GRACE_MS,
        service.hashJti('new'),
        newExpiresAt,
      ]);
      expect(REFRESH_REUSE_GRACE_MS).toBe(120_000);
    });

    it('returns false when the statement inserts no row', async () => {
      executeRaw.mockResolvedValueOnce(0);

      await expect(
        service.rotate({
          presentedJti: 'old',
          newJti: 'new',
          newExpiresAt: new Date(),
        }),
      ).resolves.toBe(false);
    });
  });

  describe('rejectRotation', () => {
    const row = (overrides: Record<string, unknown> = {}) => ({
      family_id: FAMILY,
      profile_type: 'staff',
      profile_id: PROFILE,
      restaurant_id: RESTAURANT,
      expired: false,
      family_revoked: false,
      reused: false,
      ...overrides,
    });

    it('answers REFRESH_TOKEN_INVALID when the token has no row', async () => {
      queryRaw.mockResolvedValueOnce([]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(error?.getResponse()).toMatchObject({
        statusCode: 401,
        code: 'REFRESH_TOKEN_INVALID',
      });
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('diagnoses with one SELECT that compares against the database clock', async () => {
      queryRaw.mockResolvedValueOnce([]);

      await rejection(service.rejectRotation('jti', META));

      const statement = sqlOf(queryRaw);

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(statement.sql).toContain('now()');
      expect(statement.sql).toContain('AS expired');
      expect(statement.sql).toContain('AS family_revoked');
      expect(statement.sql).toContain('AS reused');
      expect(statement.values).toEqual([
        REFRESH_REUSE_GRACE_MS,
        service.hashJti('jti'),
      ]);
    });

    it('answers SESSION_REVOKED for a revoked family without revoking or auditing again', async () => {
      queryRaw.mockResolvedValueOnce([row({ family_revoked: true })]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('answers REFRESH_TOKEN_INVALID for an expired token', async () => {
      queryRaw.mockResolvedValueOnce([row({ expired: true })]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({
        code: 'REFRESH_TOKEN_INVALID',
      });
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('revokes the family, audits the reuse for staff with ip and agent, and answers REFRESH_TOKEN_REUSED', async () => {
      queryRaw
        .mockResolvedValueOnce([row({ reused: true })])
        .mockResolvedValueOnce([{ available: true }])
        .mockResolvedValueOnce([{ family_id: FAMILY }]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({
        code: 'REFRESH_TOKEN_REUSED',
      });
      expect(sqlOf(queryRaw, 2).sql).toContain('UPDATE auth_refresh_tokens');
      expect(sqlOf(queryRaw, 2).values).toEqual([
        SessionRevokeReason.REUSE_DETECTED,
        FAMILY,
      ]);
      expect(service.isDenied(FAMILY)).toBe(true);
      expect(audit.record).toHaveBeenCalledWith(null, {
        restaurantId: RESTAURANT,
        branchId: null,
        actorStaffUserId: PROFILE,
        actorPlatformAdminId: null,
        actorRole: null,
        action: 'AUTH_SESSION_REUSE_DETECTED',
        entityType: 'AuthSession',
        entityId: FAMILY,
        reason: 'Refresh token reutilizado fuera de la ventana de gracia',
        ip: META.ip,
        userAgent: META.userAgent,
      });
    });

    it('audits a platform admin reuse with actorPlatformAdminId', async () => {
      queryRaw
        .mockResolvedValueOnce([
          row({
            reused: true,
            profile_type: 'platform_admin',
            restaurant_id: null,
          }),
        ])
        .mockResolvedValueOnce([{ available: true }])
        .mockResolvedValueOnce([{ family_id: FAMILY }]);

      await rejection(service.rejectRotation('jti', META));

      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          restaurantId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: PROFILE,
        }),
      );
    });

    it('answers SESSION_REVOKED without audit when the token is reused but the family is already revoked', async () => {
      queryRaw.mockResolvedValueOnce([
        row({ reused: true, family_revoked: true }),
      ]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('answers SESSION_REVOKED without revoking when no flag is set (race with a revocation)', async () => {
      queryRaw.mockResolvedValueOnce([row()]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('keeps answering REFRESH_TOKEN_REUSED when the audit write fails', async () => {
      audit.record.mockRejectedValueOnce(new Error('audit down'));
      queryRaw
        .mockResolvedValueOnce([row({ reused: true })])
        .mockResolvedValueOnce([{ available: true }])
        .mockResolvedValueOnce([{ family_id: FAMILY }]);

      const error = await rejection(service.rejectRotation('jti', META));

      expect(error?.getResponse()).toMatchObject({
        code: 'REFRESH_TOKEN_REUSED',
      });
    });
  });

  describe('revocations', () => {
    it('revokeFamily updates only the live rows of the family and denies the sid', async () => {
      probeThen([{ family_id: FAMILY }]);

      await service.revokeFamily(FAMILY, SessionRevokeReason.LOGOUT);

      const statement = sqlOf(queryRaw, 1);

      expect(statement.sql).toContain('revoked_at IS NULL');
      expect(statement.values).toEqual(['LOGOUT', FAMILY]);
      expect(service.isDenied(FAMILY)).toBe(true);
    });

    it('revokeAllForAuthUser returns the number of distinct families, denies each sid and filters live rows', async () => {
      probeThen(
        [
          { family_id: FAMILY },
          { family_id: FAMILY },
          { family_id: OTHER_FAMILY },
        ],
        [],
      );

      const revoked = await service.revokeAllForAuthUser(
        AUTH_USER,
        SessionRevokeReason.LOGOUT_ALL,
      );

      const statement = sqlOf(queryRaw, 1);

      expect(revoked).toBe(2);
      expect(statement.sql).toContain('auth_user_id');
      expect(statement.sql).toContain('revoked_at IS NULL');
      expect(statement.values).toEqual(['LOGOUT_ALL', AUTH_USER]);
      expect(service.isDenied(FAMILY)).toBe(true);
      expect(service.isDenied(OTHER_FAMILY)).toBe(true);
    });

    it('revokeAllForAuthUser also ends the open support sessions of the operator, denies their ids and keeps the family count', async () => {
      probeThen(
        [{ family_id: FAMILY }],
        [{ id: SUPPORT_SESSION }, { id: OTHER_SUPPORT_SESSION }],
      );

      const revoked = await service.revokeAllForAuthUser(
        AUTH_USER,
        SessionRevokeReason.PASSWORD_CHANGED,
      );
      const statement = sqlOf(queryRaw, 2);

      expect(revoked).toBe(1);
      expect(statement.sql).toContain('UPDATE support_sessions');
      expect(statement.sql).toContain("end_reason = 'REVOKED'");
      expect(statement.sql).toContain('ended_at IS NULL');
      expect(statement.sql).toContain('expires_at > now()');
      expect(statement.sql).toContain('platform_admins');
      expect(statement.values).toEqual([AUTH_USER]);
      expect(service.isDenied(SUPPORT_SESSION)).toBe(true);
      expect(service.isDenied(OTHER_SUPPORT_SESSION)).toBe(true);
    });

    it('revokeAllForAuthUser ends the support sessions even when the refresh table does not exist yet', async () => {
      queryRaw
        .mockResolvedValueOnce([{ available: false }])
        .mockResolvedValueOnce([{ id: SUPPORT_SESSION }]);

      await expect(
        service.revokeAllForAuthUser(AUTH_USER, SessionRevokeReason.LOGOUT_ALL),
      ).resolves.toBe(0);

      expect(sqlOf(queryRaw, 1).sql).toContain('UPDATE support_sessions');
      expect(service.isDenied(SUPPORT_SESSION)).toBe(true);
    });

    it('revokeAllForAuthUser tolerates a database without the support_sessions table', async () => {
      probeThen([{ family_id: FAMILY }]);
      queryRaw.mockRejectedValueOnce(missingTable());

      await expect(
        service.revokeAllForAuthUser(AUTH_USER, SessionRevokeReason.LOGOUT_ALL),
      ).resolves.toBe(1);
      expect(service.isDenied(FAMILY)).toBe(true);
    });

    it('revokeAllForAuthUser propagates any other failure while ending support sessions', async () => {
      probeThen([{ family_id: FAMILY }]);
      queryRaw.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.revokeAllForAuthUser(AUTH_USER, SessionRevokeReason.LOGOUT_ALL),
      ).rejects.toThrow('db down');
    });

    it('revokeForProfile uses the given client, returns distinct families and does not deny', async () => {
      const clientQuery = jest
        .fn()
        .mockResolvedValueOnce([
          { family_id: FAMILY },
          { family_id: FAMILY },
          { family_id: OTHER_FAMILY },
        ]) as unknown as SqlMock;

      const families = await service.revokeForProfile(
        { $queryRaw: clientQuery, $executeRaw: executeRaw } as never,
        'staff',
        PROFILE,
        SessionRevokeReason.ACCOUNT_DISABLED,
      );

      expect(families).toEqual([FAMILY, OTHER_FAMILY]);
      expect(sqlOf(clientQuery).values).toEqual([
        'ACCOUNT_DISABLED',
        'staff',
        PROFILE,
      ]);
      expect(queryRaw).not.toHaveBeenCalled();
      expect(service.isDenied(FAMILY)).toBe(false);

      service.deny(families);

      expect(service.isDenied(FAMILY)).toBe(true);
    });
  });

  describe('denied list', () => {
    it('expires an entry after the TTL', () => {
      service.deny([FAMILY]);
      expect(service.isDenied(FAMILY)).toBe(true);

      jest.advanceTimersByTime(REVOKED_SID_TTL_MS - 1000);
      expect(service.isDenied(FAMILY)).toBe(true);

      jest.advanceTimersByTime(2000);
      expect(service.isDenied(FAMILY)).toBe(false);
    });

    it('evicts the oldest entry beyond the cap', () => {
      const ids = Array.from(
        { length: REVOKED_SID_MAX_ENTRIES + 1 },
        (_, index) => `sid-${index}`,
      );

      service.deny(ids);

      expect(service.isDenied('sid-0')).toBe(false);
      expect(service.isDenied('sid-1')).toBe(true);
      expect(service.isDenied(`sid-${REVOKED_SID_MAX_ENTRIES}`)).toBe(true);
    });

    it('does not deny unknown sids', () => {
      service.deny([FAMILY]);

      expect(service.isDenied(OTHER_FAMILY)).toBe(false);
    });
  });

  describe('assertFamilyActive', () => {
    it('throws SESSION_REVOKED when the family has a revoked row and denies the sid', async () => {
      probeThen([{ revoked: 1 }]);

      const error = await rejection(service.assertFamilyActive(FAMILY));

      expect(error?.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
      expect(sqlOf(queryRaw, 1).values).toEqual([FAMILY]);
      expect(service.isDenied(FAMILY)).toBe(true);
    });

    it('does not throw when the family has no revoked row', async () => {
      probeThen([]);

      await expect(service.assertFamilyActive(FAMILY)).resolves.toBeUndefined();
      expect(service.isDenied(FAMILY)).toBe(false);
    });
  });

  describe('onModuleInit', () => {
    it('denies the families revoked in the last 24 hours', async () => {
      probeThen([{ family_id: FAMILY }, { family_id: OTHER_FAMILY }]);

      await service.onModuleInit();

      expect(sqlOf(queryRaw, 1).sql).toContain("interval '24 hours'");
      expect(service.isDenied(FAMILY)).toBe(true);
      expect(service.isDenied(OTHER_FAMILY)).toBe(true);
    });

    it('does not throw when the hydration query fails', async () => {
      availableProbe();
      queryRaw.mockRejectedValueOnce(new Error('boom'));

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });

    it('does not throw when the probe fails', async () => {
      queryRaw.mockRejectedValueOnce(new Error('db down'));

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });
  });

  describe('purgeExpired', () => {
    it('runs one statement and skips a second call within the hour', async () => {
      availableProbe();
      executeRaw.mockResolvedValue(0);

      await service.purgeExpired();
      await service.purgeExpired();

      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(sqlOf(executeRaw).sql).toContain('GROUP BY family_id');
      expect(sqlOf(executeRaw).sql).toContain('max(expires_at)');

      jest.advanceTimersByTime(PURGE_MIN_INTERVAL_MS + 1);
      await service.purgeExpired();

      expect(executeRaw).toHaveBeenCalledTimes(2);
    });

    it('propagates a failure to the caller', async () => {
      availableProbe();
      executeRaw.mockRejectedValueOnce(new Error('delete failed'));

      await expect(service.purgeExpired()).rejects.toThrow('delete failed');
    });
  });
});
