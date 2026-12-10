import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PlatformAdminStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PlatformAccessService } from '../../../common/platform-access/platform-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { RefreshSessionService } from '../../auth/application/refresh-session.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  SUPPORT_SESSION_MAX_ACTIVE,
  SUPPORT_SESSION_TTL_SECONDS,
  SupportSessionsService,
} from './support-sessions.service';

const SECRET = 'test-access-secret';
const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const ADMIN_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const OTHER_ADMIN_ID = '5b9ce2c8-7584-4bf0-83ce-1d587c9db787';
const SESSION_ID = '0f6c1f6e-3b1d-4d57-9a55-6f0d1d6b6a10';
const META = { ip: '10.0.0.7', userAgent: 'jest' };
const REASON = 'Cliente reporta caja descuadrada';

const adminToken: JwtPayload = {
  sub: 'auth-admin-1',
  profileType: LoginProfileType.PLATFORM_ADMIN,
  profileId: ADMIN_ID,
};

describe('SupportSessionsService', () => {
  const executeRaw = jest.fn();
  const adminFindFirst = jest.fn();
  const restaurantFindUnique = jest.fn();
  const sessionCount = jest.fn();
  const sessionCreate = jest.fn();
  const sessionFindUnique = jest.fn();
  const sessionFindFirst = jest.fn();
  const sessionFindMany = jest.fn();
  const sessionUpdateMany = jest.fn();
  const record = jest.fn();
  const deny = jest.fn();
  const invalidateSupportSession = jest.fn();
  const isActiveOwner = jest.fn();
  const tx = {
    $executeRaw: executeRaw,
    platformAdmin: { findFirst: adminFindFirst },
    restaurant: { findUnique: restaurantFindUnique },
    supportSession: {
      count: sessionCount,
      create: sessionCreate,
      findUnique: sessionFindUnique,
      updateMany: sessionUpdateMany,
    },
  };
  const prisma = {
    ...tx,
    supportSession: {
      ...tx.supportSession,
      findFirst: sessionFindFirst,
      findMany: sessionFindMany,
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;
  const jwt = new JwtService({});
  const service = new SupportSessionsService(
    prisma,
    jwt,
    { get: jest.fn(() => SECRET) } as unknown as ConfigService,
    { record } as unknown as AuditService,
    { deny } as unknown as RefreshSessionService,
    { invalidateSupportSession } as unknown as BranchAccessService,
    { isActiveOwner } as unknown as PlatformAccessService,
  );

  const sessionRow = (overrides: Record<string, unknown> = {}) => ({
    id: SESSION_ID,
    platformAdminId: ADMIN_ID,
    restaurantId: RESTAURANT_ID,
    reason: REASON,
    startedAt: new Date('2026-12-09T12:00:00.000Z'),
    expiresAt: new Date('2026-12-09T12:30:00.000Z'),
    endedAt: null,
    endReason: null,
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    adminFindFirst.mockResolvedValue({
      id: ADMIN_ID,
      status: PlatformAdminStatus.ACTIVE,
      firstName: 'Camila',
    });
    restaurantFindUnique.mockResolvedValue({
      id: RESTAURANT_ID,
      name: 'Casa Sur',
      slug: 'casa-sur',
    });
    sessionCount.mockResolvedValue(0);
    sessionCreate.mockResolvedValue({});
    sessionUpdateMany.mockResolvedValue({ count: 1 });
    record.mockResolvedValue(undefined);
    invalidateSupportSession.mockResolvedValue(undefined);
    isActiveOwner.mockResolvedValue(false);
  });

  describe('start', () => {
    const dto = { restaurantId: RESTAURANT_ID, reason: REASON };

    it('signs a 30 minute staff token with the imp claim, no type and no refresh token', async () => {
      const result = await service.start(adminToken, dto, META);
      const claims = jwt.verify<JwtPayload & Record<string, unknown>>(
        result.accessToken,
        { secret: SECRET },
      );

      expect(claims).toMatchObject({
        sub: 'auth-admin-1',
        profileType: LoginProfileType.STAFF,
        profileId: result.sessionId,
        restaurantId: RESTAURANT_ID,
        sid: result.sessionId,
        imp: { sessionId: result.sessionId, platformAdminId: ADMIN_ID },
      });
      expect(claims).not.toHaveProperty('type');
      expect(claims).not.toHaveProperty('platformRole');
      expect(Number(claims.exp) - Number(claims.iat)).toBe(
        SUPPORT_SESSION_TTL_SECONDS,
      );
      expect(SUPPORT_SESSION_TTL_SECONDS).toBe(1800);
      expect(result).not.toHaveProperty('refreshToken');
    });

    it('signs the support token with HS256 only', async () => {
      const result = await service.start(adminToken, dto, META);
      const decoded = jwt.decode<{ header: { alg: string } }>(
        result.accessToken,
        { complete: true },
      );

      expect(decoded.header.alg).toBe('HS256');
      expect(() =>
        jwt.verify(result.accessToken, {
          secret: SECRET,
          algorithms: ['HS256'],
        }),
      ).not.toThrow();
    });

    it('returns the contract shape and persists the same expiry as the token', async () => {
      const result = await service.start(adminToken, dto, META);
      const created = (
        sessionCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      const claims = jwt.decode<{ exp: number }>(result.accessToken);

      expect(result).toEqual({
        sessionId: result.sessionId,
        accessToken: result.accessToken,
        expiresAt: new Date(claims.exp * 1000).toISOString(),
        restaurant: { id: RESTAURANT_ID, name: 'Casa Sur', slug: 'casa-sur' },
        operatorFirstName: 'Camila',
      });
      expect(created).toEqual({
        id: result.sessionId,
        platformAdminId: ADMIN_ID,
        restaurantId: RESTAURANT_ID,
        reason: REASON,
        expiresAt: new Date(claims.exp * 1000),
        ip: '10.0.0.7',
        userAgent: 'jest',
      });
    });

    it('audits SUPPORT_SESSION_STARTED inside the same transaction, fail closed', async () => {
      const result = await service.start(adminToken, dto, META);

      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          restaurantId: RESTAURANT_ID,
          branchId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: ADMIN_ID,
          actorRole: null,
          action: 'SUPPORT_SESSION_STARTED',
          entityType: 'SupportSession',
          entityId: result.sessionId,
          reason: REASON,
          ip: '10.0.0.7',
          userAgent: 'jest',
        }),
        { failClosed: true },
      );
    });

    it('never returns a token when the audit write fails', async () => {
      record.mockRejectedValue(new Error('audit down'));

      await expect(service.start(adminToken, dto, META)).rejects.toThrow(
        'audit down',
      );
    });

    it('serialises concurrent starts of one admin with an advisory lock before counting', async () => {
      await service.start(adminToken, dto, META);

      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        sessionCount.mock.invocationCallOrder[0],
      );
    });

    it('rejects the fourth open session with 409 SUPPORT_SESSION_LIMIT', async () => {
      sessionCount.mockResolvedValue(SUPPORT_SESSION_MAX_ACTIVE);

      let caught: unknown;

      try {
        await service.start(adminToken, dto, META);
      } catch (error) {
        caught = error;
      }

      expect(SUPPORT_SESSION_MAX_ACTIVE).toBe(3);
      expect(caught).toBeInstanceOf(ConflictException);
      expect((caught as ConflictException).getResponse()).toMatchObject({
        statusCode: 409,
        code: 'SUPPORT_SESSION_LIMIT',
      });
      expect(sessionCreate).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });

    it('counts only live sessions of the admin', async () => {
      await service.start(adminToken, dto, META);

      expect(sessionCount).toHaveBeenCalledWith({
        where: {
          platformAdminId: ADMIN_ID,
          endedAt: null,
          expiresAt: { gt: expect.any(Date) as Date },
        },
      });
    });

    it('rechecks the admin in the database: disabled or invited admins get 403 PLATFORM_ADMIN_INACTIVE', async () => {
      for (const status of [
        PlatformAdminStatus.DISABLED,
        PlatformAdminStatus.INVITED,
      ]) {
        adminFindFirst.mockResolvedValue({
          id: ADMIN_ID,
          status,
          firstName: 'Camila',
        });

        await expect(
          service.start(adminToken, dto, META),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }

      adminFindFirst.mockResolvedValue(null);
      await expect(service.start(adminToken, dto, META)).rejects.toMatchObject({
        response: { code: 'PLATFORM_ADMIN_INACTIVE' },
      });
      expect(adminFindFirst).toHaveBeenCalledWith({
        where: { id: ADMIN_ID, authUserId: 'auth-admin-1' },
        select: { id: true, status: true, firstName: true },
      });
      expect(sessionCreate).not.toHaveBeenCalled();
    });

    it('answers 404 RESTAURANT_NOT_FOUND for an unknown restaurant and accepts any restaurant status', async () => {
      restaurantFindUnique.mockResolvedValue(null);

      await expect(service.start(adminToken, dto, META)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(restaurantFindUnique).toHaveBeenCalledWith({
        where: { id: RESTAURANT_ID },
        select: { id: true, name: true, slug: true },
      });
    });
  });

  describe('end', () => {
    beforeEach(() => {
      sessionFindUnique.mockResolvedValue(sessionRow());
    });

    it('lets the admin who started the session end it, audits it and revokes the token at once', async () => {
      const result = await service.end(adminToken, SESSION_ID, META);

      expect(result).toEqual({
        sessionId: SESSION_ID,
        endedAt: expect.any(String) as string,
      });
      expect(sessionUpdateMany).toHaveBeenCalledWith({
        where: { id: SESSION_ID, endedAt: null },
        data: { endedAt: expect.any(Date) as Date, endReason: 'MANUAL' },
      });
      expect(record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          restaurantId: RESTAURANT_ID,
          branchId: null,
          actorPlatformAdminId: ADMIN_ID,
          action: 'SUPPORT_SESSION_ENDED',
          entityType: 'SupportSession',
          entityId: SESSION_ID,
          reason: REASON,
        }),
        { failClosed: true },
      );
      expect(deny).toHaveBeenCalledWith([SESSION_ID]);
      expect(invalidateSupportSession).toHaveBeenCalledWith(SESSION_ID);
      expect(isActiveOwner).not.toHaveBeenCalled();
    });

    it('lets any active OWNER end a session opened by someone else, audited as the owner', async () => {
      isActiveOwner.mockResolvedValue(true);
      sessionFindUnique.mockResolvedValue(
        sessionRow({ platformAdminId: OTHER_ADMIN_ID }),
      );

      await service.end(adminToken, SESSION_ID, META);

      expect(record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ actorPlatformAdminId: ADMIN_ID }),
        { failClosed: true },
      );
    });

    it('hides sessions of other admins from non owners with 404 SUPPORT_SESSION_NOT_FOUND', async () => {
      sessionFindUnique.mockResolvedValue(
        sessionRow({ platformAdminId: OTHER_ADMIN_ID }),
      );

      let caught: unknown;

      try {
        await service.end(adminToken, SESSION_ID, META);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(NotFoundException);
      expect((caught as NotFoundException).getResponse()).toMatchObject({
        code: 'SUPPORT_SESSION_NOT_FOUND',
      });
      expect(sessionUpdateMany).not.toHaveBeenCalled();
      expect(deny).not.toHaveBeenCalled();
    });

    it('answers 404 SUPPORT_SESSION_NOT_FOUND for an unknown session', async () => {
      sessionFindUnique.mockResolvedValue(null);

      await expect(
        service.end(adminToken, SESSION_ID, META),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is idempotent: an already ended session keeps its endedAt, writes no second audit row and still revokes', async () => {
      const endedAt = new Date('2026-12-09T12:10:00.000Z');

      sessionUpdateMany.mockResolvedValue({ count: 0 });
      sessionFindUnique
        .mockResolvedValueOnce(sessionRow({ endedAt }))
        .mockResolvedValueOnce({ endedAt });

      const result = await service.end(adminToken, SESSION_ID, META);

      expect(result).toEqual({
        sessionId: SESSION_ID,
        endedAt: endedAt.toISOString(),
      });
      expect(record).not.toHaveBeenCalled();
      expect(deny).toHaveBeenCalledWith([SESSION_ID]);
    });
  });

  describe('endCurrent', () => {
    const supportToken: JwtPayload = {
      sub: 'auth-admin-1',
      profileType: LoginProfileType.STAFF,
      profileId: SESSION_ID,
      restaurantId: RESTAURANT_ID,
      sid: SESSION_ID,
      imp: { sessionId: SESSION_ID, platformAdminId: ADMIN_ID },
    };

    it('ends the session of the token and audits it as the operator', async () => {
      sessionFindFirst.mockResolvedValue(sessionRow());

      const result = await service.endCurrent(supportToken, META);

      expect(sessionFindFirst).toHaveBeenCalledWith({
        where: { id: SESSION_ID, platformAdminId: ADMIN_ID },
      });
      expect(result.sessionId).toBe(SESSION_ID);
      expect(record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          actorPlatformAdminId: ADMIN_ID,
          action: 'SUPPORT_SESSION_ENDED',
        }),
        { failClosed: true },
      );
      expect(deny).toHaveBeenCalledWith([SESSION_ID]);
    });

    it('refuses a regular staff token with 404 SUPPORT_SESSION_NOT_FOUND', async () => {
      await expect(
        service.endCurrent(
          { ...supportToken, imp: undefined, profileId: 'staff-1' },
          META,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(sessionFindFirst).not.toHaveBeenCalled();
    });

    it('answers 401 SUPPORT_SESSION_ENDED when the row is gone', async () => {
      sessionFindFirst.mockResolvedValue(null);

      await expect(
        service.endCurrent(supportToken, META),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('list', () => {
    it('lists newest first with the computed status', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-09T12:45:00.000Z'));

      const base = {
        reason: REASON,
        restaurant: { id: RESTAURANT_ID, name: 'Casa Sur', slug: 'casa-sur' },
        platformAdmin: { id: ADMIN_ID, firstName: 'Camila', lastName: 'Rojas' },
        startedAt: new Date('2026-12-09T12:00:00.000Z'),
      };

      sessionFindMany.mockResolvedValue([
        {
          ...base,
          id: 'active',
          expiresAt: new Date('2026-12-09T13:00:00.000Z'),
          endedAt: null,
        },
        {
          ...base,
          id: 'expired',
          expiresAt: new Date('2026-12-09T12:30:00.000Z'),
          endedAt: null,
        },
        {
          ...base,
          id: 'ended',
          expiresAt: new Date('2026-12-09T12:30:00.000Z'),
          endedAt: new Date('2026-12-09T12:10:00.000Z'),
        },
      ]);

      try {
        const result = await service.list({
          restaurantId: RESTAURANT_ID,
          limit: 5,
        });

        expect(sessionFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { restaurantId: RESTAURANT_ID },
            orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
            take: 5,
          }),
        );
        expect(result.items.map((item) => item.status)).toEqual([
          'ACTIVE',
          'EXPIRED',
          'ENDED',
        ]);
        expect(result.items[0]).toEqual({
          sessionId: 'active',
          restaurant: base.restaurant,
          operator: base.platformAdmin,
          reason: REASON,
          startedAt: '2026-12-09T12:00:00.000Z',
          expiresAt: '2026-12-09T13:00:00.000Z',
          endedAt: null,
          status: 'ACTIVE',
        });
        expect(result.items[2].endedAt).toBe('2026-12-09T12:10:00.000Z');
      } finally {
        jest.useRealTimers();
      }
    });

    it('defaults to 20 rows and every restaurant', async () => {
      sessionFindMany.mockResolvedValue([]);

      await service.list({});

      expect(sessionFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {}, take: 20 }),
      );
    });
  });

  describe('listMine', () => {
    const base = {
      reason: REASON,
      restaurant: { id: RESTAURANT_ID, name: 'Casa Sur', slug: 'casa-sur' },
      platformAdmin: { id: ADMIN_ID, firstName: 'Camila', lastName: 'Rojas' },
      startedAt: new Date('2026-12-09T12:00:00.000Z'),
      expiresAt: new Date('2026-12-09T12:30:00.000Z'),
      endedAt: null,
    };

    it('forces the operator filter from the token', async () => {
      sessionFindMany.mockResolvedValue([]);

      await service.listMine(adminToken, {});

      expect(sessionFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { platformAdminId: ADMIN_ID },
          orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
          take: 20,
        }),
      );
    });

    it('combines the own filter with the restaurant filter and the limit', async () => {
      sessionFindMany.mockResolvedValue([]);

      await service.listMine(adminToken, {
        restaurantId: RESTAURANT_ID,
        limit: 5,
      });

      expect(sessionFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { platformAdminId: ADMIN_ID, restaurantId: RESTAURANT_ID },
          take: 5,
        }),
      );
    });

    it('never lets the caller choose another operator', async () => {
      sessionFindMany.mockResolvedValue([]);

      await service.listMine(adminToken, {
        platformAdminId: OTHER_ADMIN_ID,
      } as never);

      expect(sessionFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { platformAdminId: ADMIN_ID } }),
      );
    });

    it('returns the same item shape as the full list with the computed status', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-09T12:10:00.000Z'));
      sessionFindMany.mockResolvedValue([{ ...base, id: SESSION_ID }]);

      try {
        const result = await service.listMine(adminToken, {});

        expect(result).toEqual({
          items: [
            {
              sessionId: SESSION_ID,
              restaurant: base.restaurant,
              operator: base.platformAdmin,
              reason: REASON,
              startedAt: '2026-12-09T12:00:00.000Z',
              expiresAt: '2026-12-09T12:30:00.000Z',
              endedAt: null,
              status: 'ACTIVE',
            },
          ],
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
