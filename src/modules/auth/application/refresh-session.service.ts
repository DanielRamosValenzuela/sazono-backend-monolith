import { createHash } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { RequestMeta } from '../interfaces/request-meta.interface';
import {
  AVAILABILITY_RETRY_MS,
  PURGE_MIN_INTERVAL_MS,
  REFRESH_REUSE_GRACE_MS,
  REVOKED_SID_MAX_ENTRIES,
  REVOKED_SID_TTL_MS,
  SessionRevokeReason,
  type SessionProfileType,
  type SessionSqlClient,
} from './refresh-session.constants';
import {
  refreshTokenInvalidError,
  refreshTokenReusedError,
  sessionRevokedError,
} from './refresh-session.errors';

type FamilyRow = { family_id: string };

type DiagnoseRow = {
  family_id: string;
  profile_type: string;
  profile_id: string;
  restaurant_id: string | null;
  expired: boolean;
  family_revoked: boolean;
  reused: boolean;
};

export type RegisterRefreshTokenInput = {
  familyId: string;
  jti: string;
  expiresAt: Date;
  authUserId: string;
  profileType: SessionProfileType;
  profileId: string;
  restaurantId: string | null;
  userAgent: string | null;
};

export type RotateRefreshTokenInput = {
  presentedJti: string;
  newJti: string;
  newExpiresAt: Date;
};

function distinctFamilies(rows: FamilyRow[]): string[] {
  return [...new Set(rows.map((row) => row.family_id))];
}

@Injectable()
export class RefreshSessionService implements OnModuleInit {
  private readonly logger = new Logger(RefreshSessionService.name);
  private ready = false;
  private unavailableUntil = 0;
  private warnedUnavailable = false;
  private lastPurgeAt: number | null = null;
  private readonly denied = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      if (!(await this.isAvailable())) {
        return;
      }

      const rows = await this.prisma.$queryRaw<FamilyRow[]>(
        Prisma.sql`SELECT DISTINCT family_id::text AS family_id FROM auth_refresh_tokens WHERE revoked_at > now() - interval '24 hours'`,
      );

      this.deny(rows.map((row) => row.family_id));
    } catch (error) {
      this.logger.error(
        `No se pudo hidratar la lista de sesiones cerradas: ${this.describe(error)}`,
      );
    }
  }

  async isAvailable(): Promise<boolean> {
    if (this.ready) {
      return true;
    }

    if (Date.now() < this.unavailableUntil) {
      return false;
    }

    const rows = await this.prisma.$queryRaw<{ available: boolean }[]>(
      Prisma.sql`SELECT to_regclass('public.auth_refresh_tokens') IS NOT NULL AS available`,
    );

    if (rows[0]?.available === true) {
      this.ready = true;
      return true;
    }

    this.unavailableUntil = Date.now() + AVAILABILITY_RETRY_MS;

    if (!this.warnedUnavailable) {
      this.warnedUnavailable = true;
      this.logger.warn(
        'La tabla auth_refresh_tokens no existe: las sesiones funcionan sin estado hasta aplicar la migración.',
      );
    }

    return false;
  }

  hashJti(jti: string): string {
    return createHash('sha256').update(jti).digest('hex');
  }

  async register(input: RegisterRefreshTokenInput): Promise<void> {
    if (!(await this.isAvailable())) {
      return;
    }

    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO auth_refresh_tokens (family_id, token_hash, auth_user_id, profile_type, profile_id, restaurant_id, user_agent, expires_at)
      VALUES (${input.familyId}::uuid, ${this.hashJti(input.jti)}::text, ${input.authUserId}::uuid, ${input.profileType}::text, ${input.profileId}::uuid, ${input.restaurantId}::uuid, ${input.userAgent}::text, ${input.expiresAt}::timestamptz)
    `);
  }

  async rotate(input: RotateRefreshTokenInput): Promise<boolean> {
    const presentedHash = this.hashJti(input.presentedJti);
    const newHash = this.hashJti(input.newJti);

    const inserted = await this.prisma.$executeRaw(Prisma.sql`
      WITH consumed AS (
        UPDATE auth_refresh_tokens t
        SET used_at = COALESCE(t.used_at, now())
        WHERE t.token_hash = ${presentedHash}::text
          AND t.revoked_at IS NULL
          AND t.expires_at > now()
          AND (t.used_at IS NULL OR t.used_at > now() - (${REFRESH_REUSE_GRACE_MS}::int * interval '1 millisecond'))
          AND NOT EXISTS (
            SELECT 1 FROM auth_refresh_tokens r
            WHERE r.family_id = t.family_id AND r.revoked_at IS NOT NULL
          )
        RETURNING t.family_id, t.auth_user_id, t.profile_type, t.profile_id, t.restaurant_id, t.user_agent
      )
      INSERT INTO auth_refresh_tokens (family_id, token_hash, auth_user_id, profile_type, profile_id, restaurant_id, user_agent, expires_at)
      SELECT family_id, ${newHash}::text, auth_user_id, profile_type, profile_id, restaurant_id, user_agent, ${input.newExpiresAt}::timestamptz
      FROM consumed
    `);

    return inserted === 1;
  }

  async rejectRotation(
    presentedJti: string,
    meta: RequestMeta,
  ): Promise<never> {
    const rows = await this.prisma.$queryRaw<DiagnoseRow[]>(Prisma.sql`
      SELECT t.family_id::text AS family_id, t.profile_type AS profile_type, t.profile_id::text AS profile_id, t.restaurant_id::text AS restaurant_id,
        (t.expires_at <= now()) AS expired,
        (t.revoked_at IS NOT NULL OR EXISTS (SELECT 1 FROM auth_refresh_tokens r WHERE r.family_id = t.family_id AND r.revoked_at IS NOT NULL)) AS family_revoked,
        (t.used_at IS NOT NULL AND t.used_at <= now() - (${REFRESH_REUSE_GRACE_MS}::int * interval '1 millisecond')) AS reused
      FROM auth_refresh_tokens t
      WHERE t.token_hash = ${this.hashJti(presentedJti)}::text
    `);
    const row = rows[0];

    if (!row) {
      throw refreshTokenInvalidError();
    }

    if (row.family_revoked) {
      throw sessionRevokedError();
    }

    if (row.expired) {
      throw refreshTokenInvalidError();
    }

    if (row.reused) {
      await this.revokeFamily(
        row.family_id,
        SessionRevokeReason.REUSE_DETECTED,
      );
      await this.recordReuse(row, meta);
      this.logger.warn(
        `Refresh token reutilizado: familia ${row.family_id} (${row.profile_type}) cerrada`,
      );
      throw refreshTokenReusedError();
    }

    throw sessionRevokedError();
  }

  async revokeFamily(
    familyId: string,
    reason: SessionRevokeReason,
  ): Promise<void> {
    if (!(await this.isAvailable())) {
      return;
    }

    await this.prisma.$queryRaw(Prisma.sql`
      UPDATE auth_refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}::text
      WHERE family_id = ${familyId}::uuid AND revoked_at IS NULL
      RETURNING family_id::text AS family_id
    `);

    this.deny([familyId]);
  }

  async revokeAllForAuthUser(
    authUserId: string,
    reason: SessionRevokeReason,
  ): Promise<number> {
    const families = (await this.isAvailable())
      ? await this.revokeFamiliesOfAuthUser(authUserId, reason)
      : [];

    await this.endSupportSessionsOfAuthUser(authUserId);

    return families.length;
  }

  private async revokeFamiliesOfAuthUser(
    authUserId: string,
    reason: SessionRevokeReason,
  ): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<FamilyRow[]>(Prisma.sql`
      UPDATE auth_refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}::text
      WHERE auth_user_id = ${authUserId}::uuid AND revoked_at IS NULL
      RETURNING family_id::text AS family_id
    `);
    const families = distinctFamilies(rows);

    this.deny(families);

    return families;
  }

  private async endSupportSessionsOfAuthUser(
    authUserId: string,
  ): Promise<void> {
    try {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        UPDATE support_sessions SET ended_at = now(), end_reason = 'REVOKED'
        WHERE ended_at IS NULL AND expires_at > now()
          AND platform_admin_id IN (SELECT id FROM platform_admins WHERE auth_user_id = ${authUserId}::uuid)
        RETURNING id::text AS id
      `);

      this.deny(rows.map((row) => row.id));
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }
    }
  }

  async revokeForProfile(
    client: SessionSqlClient,
    profileType: SessionProfileType,
    profileId: string,
    reason: SessionRevokeReason,
  ): Promise<string[]> {
    const rows = await client.$queryRaw<FamilyRow[]>(Prisma.sql`
      UPDATE auth_refresh_tokens SET revoked_at = now(), revoked_reason = ${reason}::text
      WHERE profile_type = ${profileType}::text AND profile_id = ${profileId}::uuid AND revoked_at IS NULL
      RETURNING family_id::text AS family_id
    `);

    return distinctFamilies(rows);
  }

  deny(familyIds: string[]): void {
    const now = Date.now();

    for (const [familyId, expiresAt] of this.denied) {
      if (expiresAt <= now) {
        this.denied.delete(familyId);
      }
    }

    for (const familyId of familyIds) {
      this.denied.delete(familyId);
      this.denied.set(familyId, now + REVOKED_SID_TTL_MS);
    }

    while (this.denied.size > REVOKED_SID_MAX_ENTRIES) {
      const oldest = this.denied.keys().next().value;

      if (oldest === undefined) {
        break;
      }

      this.denied.delete(oldest);
    }
  }

  isDenied(familyId: string): boolean {
    const expiresAt = this.denied.get(familyId);

    if (expiresAt === undefined) {
      return false;
    }

    if (expiresAt <= Date.now()) {
      this.denied.delete(familyId);
      return false;
    }

    return true;
  }

  async assertFamilyActive(familyId: string): Promise<void> {
    if (!(await this.isAvailable())) {
      return;
    }

    const rows = await this.prisma.$queryRaw<{ revoked: number }[]>(
      Prisma.sql`SELECT 1 AS revoked FROM auth_refresh_tokens WHERE family_id = ${familyId}::uuid AND revoked_at IS NOT NULL LIMIT 1`,
    );

    if (rows.length > 0) {
      this.deny([familyId]);
      throw sessionRevokedError();
    }
  }

  async purgeExpired(): Promise<void> {
    const now = Date.now();

    if (
      this.lastPurgeAt !== null &&
      now - this.lastPurgeAt < PURGE_MIN_INTERVAL_MS
    ) {
      return;
    }

    this.lastPurgeAt = now;

    if (!(await this.isAvailable())) {
      return;
    }

    await this.prisma.$executeRaw(
      Prisma.sql`DELETE FROM auth_refresh_tokens WHERE family_id IN (SELECT family_id FROM auth_refresh_tokens GROUP BY family_id HAVING max(expires_at) < now() - interval '1 day')`,
    );
  }

  private async recordReuse(row: DiagnoseRow, meta: RequestMeta) {
    const isStaff = row.profile_type === 'staff';

    try {
      await this.auditService.record(null, {
        restaurantId: row.restaurant_id,
        branchId: null,
        actorStaffUserId: isStaff ? row.profile_id : null,
        actorPlatformAdminId: isStaff ? null : row.profile_id,
        actorRole: null,
        action: 'AUTH_SESSION_REUSE_DETECTED',
        entityType: 'AuthSession',
        entityId: row.family_id,
        reason: 'Refresh token reutilizado fuera de la ventana de gracia',
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    } catch (error) {
      this.logger.error(
        `No se pudo auditar el reuso de la sesión ${row.family_id}: ${this.describe(error)}`,
      );
    }
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
