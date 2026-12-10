import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PlatformAdminStatus, Prisma } from '@prisma/client';
import type { SupportSession } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PlatformAccessService } from '../../../common/platform-access/platform-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  supportSessionEndedError,
  supportSessionLimitError,
  supportSessionNotFoundError,
} from '../../auth/application/impersonation.errors';
import { JWT_ALGORITHM } from '../../auth/application/jwt-algorithm';
import { RefreshSessionService } from '../../auth/application/refresh-session.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { RequestMeta } from '../../auth/interfaces/request-meta.interface';
import type {
  EndSupportSessionResponseDto,
  ListSupportSessionsResponseDto,
  StartSupportSessionDto,
  StartSupportSessionResponseDto,
  SupportSessionStatus,
} from '../presentation/http/dto/support-sessions.dto';

export const SUPPORT_SESSION_TTL_SECONDS = 30 * 60;
export const SUPPORT_SESSION_MAX_ACTIVE = 3;
export const SUPPORT_SESSION_DEFAULT_LIST_LIMIT = 20;
const SUPPORT_SESSION_END_REASON_MANUAL = 'MANUAL';

type SessionClient = Pick<
  Prisma.TransactionClient,
  'supportSession' | 'auditLog'
>;

function statusOf(
  session: Pick<SupportSession, 'endedAt' | 'expiresAt'>,
  now: Date,
): SupportSessionStatus {
  if (session.endedAt) {
    return 'ENDED';
  }

  return session.expiresAt.getTime() <= now.getTime() ? 'EXPIRED' : 'ACTIVE';
}

@Injectable()
export class SupportSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
    private readonly sessions: RefreshSessionService,
    private readonly branchAccess: BranchAccessService,
    private readonly platformAccess: PlatformAccessService,
  ) {}

  async start(
    authUser: JwtPayload,
    dto: StartSupportSessionDto,
    meta: RequestMeta,
  ): Promise<StartSupportSessionResponseDto> {
    const sessionId = randomUUID();

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-session:${authUser.profileId}`}))`;

      const admin = await tx.platformAdmin.findFirst({
        where: { id: authUser.profileId, authUserId: authUser.sub },
        select: { id: true, status: true, firstName: true },
      });

      if (admin?.status !== PlatformAdminStatus.ACTIVE) {
        throw new ForbiddenException({
          message: 'Tu cuenta de plataforma no está activa.',
          code: 'PLATFORM_ADMIN_INACTIVE',
        });
      }

      const restaurant = await tx.restaurant.findUnique({
        where: { id: dto.restaurantId },
        select: { id: true, name: true, slug: true },
      });

      if (!restaurant) {
        throw new NotFoundException({
          message: 'El restaurante indicado no existe.',
          code: 'RESTAURANT_NOT_FOUND',
        });
      }

      const active = await tx.supportSession.count({
        where: {
          platformAdminId: admin.id,
          endedAt: null,
          expiresAt: { gt: new Date() },
        },
      });

      if (active >= SUPPORT_SESSION_MAX_ACTIVE) {
        throw supportSessionLimitError(SUPPORT_SESSION_MAX_ACTIVE);
      }

      const accessToken = await this.signAccessToken(
        authUser.sub,
        sessionId,
        admin.id,
        restaurant.id,
      );
      const expiresAt = this.expiryOf(accessToken);

      await tx.supportSession.create({
        data: {
          id: sessionId,
          platformAdminId: admin.id,
          restaurantId: restaurant.id,
          reason: dto.reason,
          expiresAt,
          ip: meta.ip,
          userAgent: meta.userAgent,
        },
      });
      await this.auditService.record(
        tx,
        {
          restaurantId: restaurant.id,
          branchId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: admin.id,
          actorRole: null,
          action: 'SUPPORT_SESSION_STARTED',
          entityType: 'SupportSession',
          entityId: sessionId,
          after: { sessionId, expiresAt: expiresAt.toISOString() },
          reason: dto.reason,
          ip: meta.ip,
          userAgent: meta.userAgent,
        },
        { failClosed: true },
      );

      return {
        sessionId,
        accessToken,
        expiresAt: expiresAt.toISOString(),
        restaurant,
        operatorFirstName: admin.firstName,
      };
    });
  }

  async end(
    authUser: JwtPayload,
    sessionId: string,
    meta: RequestMeta,
  ): Promise<EndSupportSessionResponseDto> {
    const session = await this.prisma.supportSession.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw supportSessionNotFoundError();
    }

    if (
      session.platformAdminId !== authUser.profileId &&
      !(await this.platformAccess.isActiveOwner(authUser))
    ) {
      throw supportSessionNotFoundError();
    }

    return this.endAndRevoke(session, authUser.profileId, meta);
  }

  async endCurrent(
    authUser: JwtPayload,
    meta: RequestMeta,
  ): Promise<EndSupportSessionResponseDto> {
    if (!authUser.imp || authUser.profileType !== LoginProfileType.STAFF) {
      throw supportSessionNotFoundError();
    }

    const session = await this.prisma.supportSession.findFirst({
      where: {
        id: authUser.imp.sessionId,
        platformAdminId: authUser.imp.platformAdminId,
      },
    });

    if (!session) {
      throw supportSessionEndedError();
    }

    return this.endAndRevoke(session, session.platformAdminId, meta);
  }

  listMine(
    authUser: JwtPayload,
    query: { restaurantId?: string; limit?: number },
  ): Promise<ListSupportSessionsResponseDto> {
    return this.list(query, authUser.profileId);
  }

  async list(
    query: { restaurantId?: string; limit?: number },
    platformAdminId?: string,
  ): Promise<ListSupportSessionsResponseDto> {
    const now = new Date();
    const rows = await this.prisma.supportSession.findMany({
      where: {
        ...(platformAdminId === undefined ? {} : { platformAdminId }),
        ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}),
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? SUPPORT_SESSION_DEFAULT_LIST_LIMIT,
      include: {
        restaurant: { select: { id: true, name: true, slug: true } },
        platformAdmin: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    return {
      items: rows.map((row) => ({
        sessionId: row.id,
        restaurant: row.restaurant,
        operator: row.platformAdmin,
        reason: row.reason,
        startedAt: row.startedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
        status: statusOf(row, now),
      })),
    };
  }

  private async endAndRevoke(
    session: SupportSession,
    actorPlatformAdminId: string,
    meta: RequestMeta,
  ): Promise<EndSupportSessionResponseDto> {
    const endedAt = await this.prisma.$transaction(async (tx) => {
      const ended = await this.markEnded(
        tx,
        session,
        actorPlatformAdminId,
        meta,
      );

      if (ended) {
        return ended;
      }

      const current = await tx.supportSession.findUnique({
        where: { id: session.id },
        select: { endedAt: true },
      });

      return current?.endedAt ?? new Date();
    });

    this.sessions.deny([session.id]);
    await this.branchAccess.invalidateSupportSession(session.id);

    return { sessionId: session.id, endedAt: endedAt.toISOString() };
  }

  private async markEnded(
    client: SessionClient,
    session: SupportSession,
    actorPlatformAdminId: string,
    meta: RequestMeta,
  ): Promise<Date | null> {
    const endedAt = new Date();
    const { count } = await client.supportSession.updateMany({
      where: { id: session.id, endedAt: null },
      data: { endedAt, endReason: SUPPORT_SESSION_END_REASON_MANUAL },
    });

    if (count === 0) {
      return null;
    }

    await this.auditService.record(
      client,
      {
        restaurantId: session.restaurantId,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId,
        actorRole: null,
        action: 'SUPPORT_SESSION_ENDED',
        entityType: 'SupportSession',
        entityId: session.id,
        after: {
          sessionId: session.id,
          endReason: SUPPORT_SESSION_END_REASON_MANUAL,
        },
        reason: session.reason,
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
      { failClosed: true },
    );

    return endedAt;
  }

  private signAccessToken(
    authUserId: string,
    sessionId: string,
    platformAdminId: string,
    restaurantId: string,
  ): Promise<string> {
    const payload: JwtPayload = {
      sub: authUserId,
      profileType: LoginProfileType.STAFF,
      profileId: sessionId,
      restaurantId,
      sid: sessionId,
      imp: { sessionId, platformAdminId },
    };

    return this.jwtService.signAsync(payload, {
      secret:
        this.configService.get<string>('JWT_ACCESS_TOKEN_SECRET') ??
        'change-me',
      algorithm: JWT_ALGORITHM,
      expiresIn: SUPPORT_SESSION_TTL_SECONDS,
    });
  }

  private expiryOf(accessToken: string): Date {
    const decoded = this.jwtService.decode<{ exp?: unknown } | null>(
      accessToken,
    );

    if (typeof decoded?.exp !== 'number') {
      throw new Error(
        'No se pudo calcular la expiración del token de soporte.',
      );
    }

    return new Date(decoded.exp * 1000);
  }
}
