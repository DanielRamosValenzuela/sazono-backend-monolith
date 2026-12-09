import { Logger } from '@nestjs/common';
import { PlatformAdminStatus, PlatformRole, Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PlatformAccessService } from '../../../common/platform-access/platform-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { SessionRevokeReason } from '../../auth/application/refresh-session.constants';
import type { RefreshSessionService } from '../../auth/application/refresh-session.service';
import type { CreatePlatformAdminDto } from '../presentation/http/dto/platform-admins.dto';
import {
  PlatformAdminsService,
  SUPPORT_SESSION_END_REASONS,
  type PlatformAdminActor,
} from './platform-admins.service';

const ACTOR: PlatformAdminActor = {
  profileId: 'owner-1',
  authUserId: 'auth-owner-1',
};
const META = { ip: '10.0.0.1', userAgent: 'jest' };
const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

const adminRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'admin-2',
  authUserId: 'auth-2',
  firstName: 'Camila',
  lastName: 'Rojas',
  status: PlatformAdminStatus.ACTIVE,
  role: PlatformRole.SUPPORT,
  createdAt: CREATED_AT,
  ...overrides,
});

const createDto = (
  overrides: Partial<CreatePlatformAdminDto> = {},
): CreatePlatformAdminDto => ({
  email: 'Soporte@Sazono.cl',
  firstName: 'Camila',
  lastName: 'Rojas',
  password: 'Temporal-2026!',
  ...overrides,
});

describe('PlatformAdminsService', () => {
  const findMany = jest.fn();
  const findFirst = jest.fn();
  const findUnique = jest.fn();
  const create = jest.fn();
  const update = jest.fn();
  const count = jest.fn();
  const executeRaw = jest.fn();
  const record = jest.fn();
  const invalidate = jest.fn();
  const isAvailable = jest.fn();
  const revokeForProfile = jest.fn();
  const deny = jest.fn();
  const getUsersByIds = jest.fn();
  const findUserByEmail = jest.fn();
  const createUser = jest.fn();
  const deleteUser = jest.fn();
  const findActiveSessions = jest.fn();
  const endSessions = jest.fn();
  const queryRaw = jest.fn();
  const transaction = jest.fn();

  const tx = {
    platformAdmin: { findFirst, findUnique, create, update, count },
    supportSession: { findMany: findActiveSessions, updateMany: endSessions },
    $executeRaw: executeRaw,
  };
  const prisma = {
    platformAdmin: { findMany, findFirst },
    $transaction: transaction,
    $queryRaw: queryRaw,
  } as unknown as PrismaService;

  const service = new PlatformAdminsService(
    prisma,
    { record } as unknown as AuditService,
    { invalidate } as unknown as PlatformAccessService,
    {
      isAvailable,
      revokeForProfile,
      deny,
    } as unknown as RefreshSessionService,
    {
      getUsersByIds,
      findUserByEmail,
      createUser,
      deleteUser,
    } as unknown as AuthProvider,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    transaction.mockImplementation((callback: (client: unknown) => unknown) =>
      callback(tx),
    );
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });
    record.mockResolvedValue(undefined);
    invalidate.mockResolvedValue(undefined);
    isAvailable.mockResolvedValue(true);
    revokeForProfile.mockResolvedValue(['family-1']);
    queryRaw.mockResolvedValue([{ available: true }]);
    findActiveSessions.mockResolvedValue([{ id: 'support-sid-1' }]);
    endSessions.mockResolvedValue({ count: 1 });
    getUsersByIds.mockResolvedValue([
      { authUserId: 'auth-2', email: 'soporte@sazono.cl' },
    ]);
  });

  describe('list', () => {
    it('resolves every email with one batched lookup and marks the caller', async () => {
      findMany.mockResolvedValue([
        adminRow({
          id: 'owner-1',
          authUserId: 'auth-owner-1',
          role: PlatformRole.OWNER,
        }),
        adminRow(),
      ]);
      getUsersByIds.mockResolvedValue([
        { authUserId: 'auth-owner-1', email: 'dueno@sazono.cl' },
        { authUserId: 'auth-2', email: 'soporte@sazono.cl' },
      ]);

      const result = await service.list(ACTOR);

      expect(getUsersByIds).toHaveBeenCalledTimes(1);
      expect(getUsersByIds).toHaveBeenCalledWith(['auth-owner-1', 'auth-2']);
      expect(result.items).toEqual([
        {
          id: 'owner-1',
          email: 'dueno@sazono.cl',
          firstName: 'Camila',
          lastName: 'Rojas',
          role: 'OWNER',
          status: 'ACTIVE',
          createdAt: '2026-12-01T10:00:00.000Z',
          isSelf: true,
        },
        expect.objectContaining({
          id: 'admin-2',
          email: 'soporte@sazono.cl',
          role: 'SUPPORT',
          isSelf: false,
        }),
      ]);
    });

    it('returns an empty email when the identity cannot be resolved', async () => {
      findMany.mockResolvedValue([adminRow()]);
      getUsersByIds.mockResolvedValue([]);

      const result = await service.list(ACTOR);

      expect(result.items[0].email).toBe('');
    });
  });

  describe('create', () => {
    beforeEach(() => {
      findUserByEmail.mockResolvedValue(null);
      createUser.mockResolvedValue({
        authUserId: 'auth-2',
        email: 'soporte@sazono.cl',
      });
      create.mockResolvedValue(adminRow());
    });

    it('creates the identity and an ACTIVE SUPPORT row, and audits without the password', async () => {
      const result = await service.create(ACTOR, createDto(), META);

      expect(findUserByEmail).toHaveBeenCalledWith('soporte@sazono.cl');
      expect(createUser).toHaveBeenCalledWith({
        email: 'soporte@sazono.cl',
        password: 'Temporal-2026!',
        emailConfirmed: true,
        userMetadata: {
          first_name: 'Camila',
          last_name: 'Rojas',
          kind: 'platform_admin',
        },
      });
      expect(create).toHaveBeenCalledWith({
        data: {
          authUserId: 'auth-2',
          firstName: 'Camila',
          lastName: 'Rojas',
          status: PlatformAdminStatus.ACTIVE,
          role: PlatformRole.SUPPORT,
        },
      });
      expect(record).toHaveBeenCalledWith(tx, {
        restaurantId: null,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: 'owner-1',
        actorRole: null,
        action: 'PLATFORM_ADMIN_CREATED',
        entityType: 'PlatformAdmin',
        entityId: 'admin-2',
        after: {
          email: 'soporte@sazono.cl',
          firstName: 'Camila',
          lastName: 'Rojas',
          role: 'SUPPORT',
          status: 'ACTIVE',
        },
        ip: '10.0.0.1',
        userAgent: 'jest',
      });
      expect(JSON.stringify(record.mock.calls)).not.toContain('Temporal');
      expect(JSON.stringify(result)).not.toContain('Temporal');
      expect(result).toEqual({
        id: 'admin-2',
        email: 'soporte@sazono.cl',
        firstName: 'Camila',
        lastName: 'Rojas',
        role: 'SUPPORT',
        status: 'ACTIVE',
        createdAt: '2026-12-01T10:00:00.000Z',
        isSelf: false,
      });
    });

    it('always creates SUPPORT even if the caller asks for it explicitly', async () => {
      await service.create(
        ACTOR,
        createDto({ role: PlatformRole.SUPPORT }),
        META,
      );

      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({ role: PlatformRole.SUPPORT }),
      });
    });

    it('rejects an email that already has any identity (platform or staff) without linking it', async () => {
      findUserByEmail.mockResolvedValue({
        authUserId: 'auth-staff',
        email: 'soporte@sazono.cl',
      });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PLATFORM_ADMIN_EMAIL_IN_USE' },
      });
      expect(createUser).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it('maps a duplicate email reported by the provider to 409', async () => {
      createUser.mockRejectedValue({ status: 422, code: 'email_exists' });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PLATFORM_ADMIN_EMAIL_IN_USE' },
      });
      expect(create).not.toHaveBeenCalled();
    });

    it('maps a weak password to 400 PASSWORD_REJECTED', async () => {
      createUser.mockRejectedValue({ status: 422, code: 'weak_password' });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PASSWORD_REJECTED' },
      });
    });

    it('maps any other provider client error to 400 AUTH_IDENTITY_REJECTED', async () => {
      createUser.mockRejectedValue({ status: 400, code: 'validation_failed' });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'AUTH_IDENTITY_REJECTED' },
      });
    });

    it('rethrows an unexpected provider failure when the identity does not exist', async () => {
      const failure = new Error('boom');
      createUser.mockRejectedValue(failure);

      await expect(service.create(ACTOR, createDto(), META)).rejects.toBe(
        failure,
      );
    });

    it('answers 409 when the provider failed but the identity turned out to exist', async () => {
      createUser.mockRejectedValue(new Error('timeout'));
      findUserByEmail
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ authUserId: 'auth-9', email: 'x@y.cl' });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PLATFORM_ADMIN_EMAIL_IN_USE' },
      });
    });

    it('deletes the new identity when the row cannot be saved', async () => {
      const failure = new Error('db down');
      create.mockRejectedValue(failure);
      findFirst
        .mockResolvedValueOnce({
          status: PlatformAdminStatus.ACTIVE,
          role: PlatformRole.OWNER,
        })
        .mockResolvedValueOnce(null);

      await expect(service.create(ACTOR, createDto(), META)).rejects.toBe(
        failure,
      );
      expect(deleteUser).toHaveBeenCalledWith('auth-2');
    });

    it('does not delete an identity that already has a platform profile and answers 409 on a unique violation', async () => {
      create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      findFirst
        .mockResolvedValueOnce({
          status: PlatformAdminStatus.ACTIVE,
          role: PlatformRole.OWNER,
        })
        .mockResolvedValueOnce({ id: 'admin-9' });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PLATFORM_ADMIN_EMAIL_IN_USE' },
      });
      expect(deleteUser).not.toHaveBeenCalled();
    });

    it('keeps the original error when the rollback itself fails', async () => {
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const failure = new Error('db down');
      create.mockRejectedValue(failure);
      findFirst
        .mockResolvedValueOnce({
          status: PlatformAdminStatus.ACTIVE,
          role: PlatformRole.OWNER,
        })
        .mockResolvedValueOnce(null);
      deleteUser.mockRejectedValue(new Error('auth down'));

      await expect(service.create(ACTOR, createDto(), META)).rejects.toBe(
        failure,
      );
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0][0])).not.toContain('Temporal');
      logged.mockRestore();
    });

    it('refuses a caller that is no longer an active OWNER before touching the identity provider', async () => {
      findFirst.mockResolvedValue({
        status: PlatformAdminStatus.ACTIVE,
        role: PlatformRole.SUPPORT,
      });

      await expect(
        service.create(ACTOR, createDto(), META),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'PLATFORM_OWNER_REQUIRED' },
      });
      expect(findUserByEmail).not.toHaveBeenCalled();
      expect(createUser).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    beforeEach(() => {
      findUnique.mockResolvedValue(adminRow());
      count.mockResolvedValue(2);
      update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(adminRow(data)),
      );
    });

    it('forbids changing yourself without reading anything', async () => {
      await expect(
        service.update(
          ACTOR,
          'owner-1',
          { status: PlatformAdminStatus.DISABLED },
          META,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PLATFORM_ADMIN_SELF_CHANGE' },
      });
      expect(transaction).not.toHaveBeenCalled();
    });

    it('answers 404 PLATFORM_ADMIN_NOT_FOUND for an unknown admin', async () => {
      findUnique.mockResolvedValue(null);

      await expect(
        service.update(
          ACTOR,
          'admin-9',
          { status: PlatformAdminStatus.DISABLED },
          META,
        ),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'PLATFORM_ADMIN_NOT_FOUND' },
      });
      expect(update).not.toHaveBeenCalled();
    });

    it('serializes under an advisory lock and re-checks that the caller is still an active OWNER', async () => {
      findFirst.mockResolvedValue({
        status: PlatformAdminStatus.DISABLED,
        role: PlatformRole.OWNER,
      });

      await expect(
        service.update(
          ACTOR,
          'admin-2',
          { status: PlatformAdminStatus.DISABLED },
          META,
        ),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'PLATFORM_OWNER_REQUIRED' },
      });
      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(String(executeRaw.mock.calls[0][0])).toContain(
        'pg_advisory_xact_lock',
      );
      expect(findUnique).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('disables an admin: audits, revokes refresh sessions, ends support sessions, denies sids and clears the cache', async () => {
      const result = await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED, reason: 'Dejó el equipo' },
        META,
      );

      expect(update).toHaveBeenCalledWith({
        where: { id: 'admin-2' },
        data: {
          status: PlatformAdminStatus.DISABLED,
          role: PlatformRole.SUPPORT,
        },
      });
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(tx, {
        restaurantId: null,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: 'owner-1',
        actorRole: null,
        action: 'PLATFORM_ADMIN_STATUS_CHANGED',
        entityType: 'PlatformAdmin',
        entityId: 'admin-2',
        before: { status: 'ACTIVE' },
        after: { status: 'DISABLED' },
        reason: 'Dejó el equipo',
        ip: '10.0.0.1',
        userAgent: 'jest',
      });
      expect(revokeForProfile).toHaveBeenCalledWith(
        tx,
        'platform_admin',
        'admin-2',
        SessionRevokeReason.ACCOUNT_DISABLED,
      );
      expect(findActiveSessions).toHaveBeenCalledWith({
        where: {
          platformAdminId: 'admin-2',
          endedAt: null,
          expiresAt: { gt: expect.any(Date) },
        },
        select: { id: true },
      });
      expect(endSessions).toHaveBeenCalledWith({
        where: { id: { in: ['support-sid-1'] }, endedAt: null },
        data: {
          endedAt: expect.any(Date),
          endReason: SUPPORT_SESSION_END_REASONS.disabled,
        },
      });
      expect(deny).toHaveBeenCalledWith(['family-1', 'support-sid-1']);
      expect(invalidate).toHaveBeenCalledWith('admin-2');
      expect(result).toMatchObject({
        id: 'admin-2',
        status: 'DISABLED',
        role: 'SUPPORT',
        email: 'soporte@sazono.cl',
        isSelf: false,
      });
    });

    it('demotes an OWNER: audits the role change and revokes sessions with ROLE_CHANGED', async () => {
      findUnique.mockResolvedValue(adminRow({ role: PlatformRole.OWNER }));

      await service.update(
        ACTOR,
        'admin-2',
        { role: PlatformRole.SUPPORT },
        META,
      );

      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'PLATFORM_ADMIN_ROLE_CHANGED',
          before: { role: 'OWNER' },
          after: { role: 'SUPPORT' },
        }),
      );
      expect(revokeForProfile).toHaveBeenCalledWith(
        tx,
        'platform_admin',
        'admin-2',
        SessionRevokeReason.ROLE_CHANGED,
      );
      expect(endSessions).toHaveBeenCalledWith({
        where: { id: { in: ['support-sid-1'] }, endedAt: null },
        data: {
          endedAt: expect.any(Date),
          endReason: SUPPORT_SESSION_END_REASONS.demoted,
        },
      });
      expect(invalidate).toHaveBeenCalledWith('admin-2');
    });

    it('records two audit rows when status and role change together', async () => {
      findUnique.mockResolvedValue(
        adminRow({
          role: PlatformRole.OWNER,
          status: PlatformAdminStatus.DISABLED,
        }),
      );

      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.ACTIVE, role: PlatformRole.SUPPORT },
        META,
      );

      expect(record.mock.calls.map(([, input]) => input.action)).toEqual([
        'PLATFORM_ADMIN_STATUS_CHANGED',
        'PLATFORM_ADMIN_ROLE_CHANGED',
      ]);
    });

    it('promotes and re-enables without revoking anything but still clears the cache', async () => {
      findUnique.mockResolvedValue(
        adminRow({ status: PlatformAdminStatus.DISABLED }),
      );

      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.ACTIVE, role: PlatformRole.OWNER },
        META,
      );

      expect(revokeForProfile).not.toHaveBeenCalled();
      expect(endSessions).not.toHaveBeenCalled();
      expect(deny).toHaveBeenCalledWith([]);
      expect(invalidate).toHaveBeenCalledWith('admin-2');
      expect(count).not.toHaveBeenCalled();
    });

    it('is a no-op when nothing changes: no write and no audit', async () => {
      const result = await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.ACTIVE, role: PlatformRole.SUPPORT },
        META,
      );

      expect(update).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(result.status).toBe('ACTIVE');
    });

    it.each([
      ['disable', { status: PlatformAdminStatus.DISABLED }],
      ['demote', { role: PlatformRole.SUPPORT }],
    ])(
      'refuses to %s the last active OWNER with 409 PLATFORM_LAST_OWNER',
      async (_name, dto) => {
        findUnique.mockResolvedValue(adminRow({ role: PlatformRole.OWNER }));
        count.mockResolvedValue(1);

        await expect(
          service.update(ACTOR, 'admin-2', dto, META),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'PLATFORM_LAST_OWNER' },
        });
        expect(count).toHaveBeenCalledWith({
          where: {
            status: PlatformAdminStatus.ACTIVE,
            role: PlatformRole.OWNER,
          },
        });
        expect(update).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(revokeForProfile).not.toHaveBeenCalled();
      },
    );

    it('allows demoting an OWNER when another active OWNER remains', async () => {
      findUnique.mockResolvedValue(adminRow({ role: PlatformRole.OWNER }));
      count.mockResolvedValue(2);

      await service.update(
        ACTOR,
        'admin-2',
        { role: PlatformRole.SUPPORT },
        META,
      );

      expect(update).toHaveBeenCalledTimes(1);
    });

    it('does not count owners when the target is not an active OWNER', async () => {
      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED },
        META,
      );

      expect(count).not.toHaveBeenCalled();
    });

    it('skips refresh revocation but still ends support sessions when the sessions table is unavailable', async () => {
      isAvailable.mockResolvedValue(false);

      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED },
        META,
      );

      expect(revokeForProfile).not.toHaveBeenCalled();
      expect(deny).toHaveBeenCalledWith(['support-sid-1']);
    });

    it('does not touch support sessions when their table does not exist yet', async () => {
      queryRaw.mockResolvedValue([{ available: false }]);

      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED },
        META,
      );

      expect(findActiveSessions).not.toHaveBeenCalled();
      expect(endSessions).not.toHaveBeenCalled();
      expect(deny).toHaveBeenCalledWith(['family-1']);
    });

    it('does not even look for support sessions when only enabling or promoting', async () => {
      await service.update(
        ACTOR,
        'admin-2',
        { role: PlatformRole.OWNER },
        META,
      );

      expect(queryRaw).not.toHaveBeenCalled();
      expect(findActiveSessions).not.toHaveBeenCalled();
    });

    it('does not write when the admin has no active support sessions', async () => {
      findActiveSessions.mockResolvedValue([]);

      await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED },
        META,
      );

      expect(endSessions).not.toHaveBeenCalled();
      expect(deny).toHaveBeenCalledWith(['family-1']);
    });

    it('still answers when the email lookup fails after the change', async () => {
      getUsersByIds.mockRejectedValue(new Error('auth down'));

      const result = await service.update(
        ACTOR,
        'admin-2',
        { status: PlatformAdminStatus.DISABLED },
        META,
      );

      expect(result.email).toBe('');
      expect(result.status).toBe('DISABLED');
    });
  });
});
