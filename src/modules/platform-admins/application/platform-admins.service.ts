import { Inject, Injectable, Logger } from '@nestjs/common';
import { PlatformAdminStatus, PlatformRole, Prisma } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import {
  PlatformAccessService,
  platformOwnerRequiredError,
} from '../../../common/platform-access/platform-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  isClientProviderError,
  isDuplicateEmailError,
  isWeakPasswordError,
} from '../../auth/application/auth-provider-errors';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type {
  AuthenticatedIdentity,
  AuthProvider,
} from '../../auth/application/ports/auth-provider.port';
import { SessionRevokeReason } from '../../auth/application/refresh-session.constants';
import { RefreshSessionService } from '../../auth/application/refresh-session.service';
import type { RequestMeta } from '../../auth/interfaces/request-meta.interface';
import type {
  CreatePlatformAdminDto,
  PlatformAdminResponseDto,
  PlatformAdminsListResponseDto,
  UpdatePlatformAdminDto,
} from '../presentation/http/dto/platform-admins.dto';
import {
  authIdentityRejectedError,
  platformAdminEmailInUseError,
  platformAdminNotFoundError,
  platformAdminPasswordRejectedError,
  platformAdminSelfChangeError,
  platformLastOwnerError,
} from './platform-admin.errors';

export const SUPPORT_SESSION_END_REASONS = {
  disabled: 'ADMIN_DISABLED',
  demoted: 'ADMIN_ROLE_CHANGED',
} as const;

export type PlatformAdminActor = { profileId: string; authUserId: string };

type RevocationPlan = { refreshSessions: boolean; supportSessions: boolean };

type AdminRow = {
  id: string;
  authUserId: string;
  firstName: string;
  lastName: string;
  status: PlatformAdminStatus;
  role: PlatformRole;
  createdAt: Date;
};

type OwnerCheckClient = Pick<Prisma.TransactionClient, 'platformAdmin'>;

function toResponse(
  admin: AdminRow,
  email: string,
  isSelf: boolean,
): PlatformAdminResponseDto {
  return {
    id: admin.id,
    email,
    firstName: admin.firstName,
    lastName: admin.lastName,
    role: admin.role,
    status: admin.status,
    createdAt: admin.createdAt.toISOString(),
    isSelf,
  };
}

@Injectable()
export class PlatformAdminsService {
  private readonly logger = new Logger(PlatformAdminsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly platformAccess: PlatformAccessService,
    private readonly refreshSessions: RefreshSessionService,
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProvider,
  ) {}

  async list(
    actor: PlatformAdminActor,
  ): Promise<PlatformAdminsListResponseDto> {
    const admins = await this.prisma.platformAdmin.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const identities = await this.authProvider.getUsersByIds(
      admins.map((admin) => admin.authUserId),
    );
    const emails = new Map(
      identities.map((identity) => [identity.authUserId, identity.email]),
    );

    return {
      items: admins.map((admin) =>
        toResponse(
          admin,
          emails.get(admin.authUserId) ?? '',
          admin.id === actor.profileId,
        ),
      ),
    };
  }

  async create(
    actor: PlatformAdminActor,
    dto: CreatePlatformAdminDto,
    meta: RequestMeta,
  ): Promise<PlatformAdminResponseDto> {
    await this.assertActiveOwner(this.prisma, actor);

    const email = dto.email.trim().toLowerCase();

    if (await this.authProvider.findUserByEmail(email)) {
      throw platformAdminEmailInUseError();
    }

    const identity = await this.createIdentity(email, dto);

    try {
      const admin = await this.prisma.$transaction(async (tx) => {
        const created = await tx.platformAdmin.create({
          data: {
            authUserId: identity.authUserId,
            firstName: dto.firstName,
            lastName: dto.lastName,
            status: PlatformAdminStatus.ACTIVE,
            role: PlatformRole.SUPPORT,
          },
        });

        await this.auditService.record(tx, {
          restaurantId: null,
          branchId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: actor.profileId,
          actorRole: null,
          action: 'PLATFORM_ADMIN_CREATED',
          entityType: 'PlatformAdmin',
          entityId: created.id,
          after: {
            email,
            firstName: created.firstName,
            lastName: created.lastName,
            role: created.role,
            status: created.status,
          },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });

        return created;
      });

      return toResponse(admin, identity.email ?? email, false);
    } catch (error) {
      await this.rollbackIdentity(identity.authUserId);

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw platformAdminEmailInUseError();
      }

      throw error;
    }
  }

  async update(
    actor: PlatformAdminActor,
    adminId: string,
    dto: UpdatePlatformAdminDto,
    meta: RequestMeta,
  ): Promise<PlatformAdminResponseDto> {
    if (adminId === actor.profileId) {
      throw platformAdminSelfChangeError();
    }

    const mayRevoke =
      dto.status === PlatformAdminStatus.DISABLED ||
      dto.role === PlatformRole.SUPPORT;
    const plan: RevocationPlan = {
      refreshSessions: mayRevoke && (await this.refreshSessions.isAvailable()),
      supportSessions: mayRevoke && (await this.hasSupportSessionsTable()),
    };

    const { admin, sessionIds } = await this.prisma.$transaction((tx) =>
      this.applyUpdate(tx, actor, adminId, dto, meta, plan),
    );

    this.refreshSessions.deny(sessionIds);
    await this.platformAccess.invalidate(admin.id);

    const [identity] = await this.authProvider
      .getUsersByIds([admin.authUserId])
      .catch(() => [] as AuthenticatedIdentity[]);

    return toResponse(admin, identity?.email ?? '', false);
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    actor: PlatformAdminActor,
    adminId: string,
    dto: UpdatePlatformAdminDto,
    meta: RequestMeta,
    plan: RevocationPlan,
  ): Promise<{ admin: AdminRow; sessionIds: string[] }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform-admins'))`;
    await this.assertActiveOwner(tx, actor);

    const target = await tx.platformAdmin.findUnique({
      where: { id: adminId },
    });

    if (!target) {
      throw platformAdminNotFoundError();
    }

    const status = dto.status ?? target.status;
    const role = dto.role ?? target.role;
    const statusChanged = status !== target.status;
    const roleChanged = role !== target.role;

    if (!statusChanged && !roleChanged) {
      return { admin: target, sessionIds: [] };
    }

    const wasActiveOwner =
      target.status === PlatformAdminStatus.ACTIVE &&
      target.role === PlatformRole.OWNER;
    const staysActiveOwner =
      status === PlatformAdminStatus.ACTIVE && role === PlatformRole.OWNER;

    if (
      wasActiveOwner &&
      !staysActiveOwner &&
      (await tx.platformAdmin.count({
        where: {
          status: PlatformAdminStatus.ACTIVE,
          role: PlatformRole.OWNER,
        },
      })) <= 1
    ) {
      throw platformLastOwnerError();
    }

    const admin = await tx.platformAdmin.update({
      where: { id: adminId },
      data: { status, role },
    });
    const audit = (
      action: string,
      before: Prisma.InputJsonValue,
      after: Prisma.InputJsonValue,
    ) =>
      this.auditService.record(tx, {
        restaurantId: null,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: actor.profileId,
        actorRole: null,
        action,
        entityType: 'PlatformAdmin',
        entityId: admin.id,
        before,
        after,
        reason: dto.reason,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

    if (statusChanged) {
      await audit(
        'PLATFORM_ADMIN_STATUS_CHANGED',
        { status: target.status },
        { status },
      );
    }

    if (roleChanged) {
      await audit(
        'PLATFORM_ADMIN_ROLE_CHANGED',
        { role: target.role },
        { role },
      );
    }

    const disabled = statusChanged && status === PlatformAdminStatus.DISABLED;
    const demoted = roleChanged && role === PlatformRole.SUPPORT;

    if (!disabled && !demoted) {
      return { admin, sessionIds: [] };
    }

    const families = plan.refreshSessions
      ? await this.refreshSessions.revokeForProfile(
          tx,
          'platform_admin',
          admin.id,
          disabled
            ? SessionRevokeReason.ACCOUNT_DISABLED
            : SessionRevokeReason.ROLE_CHANGED,
        )
      : [];
    const supportSessionIds = plan.supportSessions
      ? await this.endSupportSessions(
          tx,
          admin.id,
          disabled
            ? SUPPORT_SESSION_END_REASONS.disabled
            : SUPPORT_SESSION_END_REASONS.demoted,
        )
      : [];

    return { admin, sessionIds: [...families, ...supportSessionIds] };
  }

  private async hasSupportSessionsTable(): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ available: boolean }[]>(
      Prisma.sql`SELECT to_regclass('public.support_sessions') IS NOT NULL AS available`,
    );

    return rows[0]?.available === true;
  }

  private async endSupportSessions(
    tx: Prisma.TransactionClient,
    platformAdminId: string,
    endReason: string,
  ): Promise<string[]> {
    const now = new Date();
    const active = await tx.supportSession.findMany({
      where: { platformAdminId, endedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    const ids = active.map((session) => session.id);

    if (ids.length > 0) {
      await tx.supportSession.updateMany({
        where: { id: { in: ids }, endedAt: null },
        data: { endedAt: now, endReason },
      });
    }

    return ids;
  }

  private async assertActiveOwner(
    client: OwnerCheckClient,
    actor: PlatformAdminActor,
  ): Promise<void> {
    const admin = await client.platformAdmin.findFirst({
      where: { id: actor.profileId, authUserId: actor.authUserId },
      select: { status: true, role: true },
    });

    if (
      admin?.status !== PlatformAdminStatus.ACTIVE ||
      admin.role !== PlatformRole.OWNER
    ) {
      throw platformOwnerRequiredError();
    }
  }

  private async createIdentity(
    email: string,
    dto: CreatePlatformAdminDto,
  ): Promise<AuthenticatedIdentity> {
    try {
      return await this.authProvider.createUser({
        email,
        password: dto.password,
        emailConfirmed: true,
        userMetadata: {
          first_name: dto.firstName,
          last_name: dto.lastName,
          kind: 'platform_admin',
        },
      });
    } catch (error) {
      if (isDuplicateEmailError(error)) {
        throw platformAdminEmailInUseError();
      }

      if (isWeakPasswordError(error)) {
        throw platformAdminPasswordRejectedError();
      }

      if (isClientProviderError(error)) {
        throw authIdentityRejectedError();
      }

      if (await this.authProvider.findUserByEmail(email).catch(() => null)) {
        throw platformAdminEmailInUseError();
      }

      throw error;
    }
  }

  private async rollbackIdentity(authUserId: string): Promise<void> {
    try {
      const linked = await this.prisma.platformAdmin.findFirst({
        where: { authUserId },
        select: { id: true },
      });

      if (!linked) {
        await this.authProvider.deleteUser(authUserId);
      }
    } catch (cause) {
      this.logger.error(
        `No se pudo revertir la identidad ${authUserId}: ${String(cause)}`,
      );
    }
  }
}
