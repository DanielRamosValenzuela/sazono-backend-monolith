import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Prisma,
  PlatformAdminStatus,
  RestaurantStatus,
  StaffUserStatus,
} from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import {
  AuditService,
  type AuditClient,
} from '../../../common/audit/audit.service';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { IntervalGate } from '../../../common/scheduling/interval-gate';
import { MailConfigService } from '../../mail/application/mail-config.service';
import { MailService } from '../../mail/application/mail.service';
import { PASSWORD_REJECTED_CODE } from '../../staff/application/reset-staff-password.service';
import type {
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/password-recovery.dto';
import { LoginAttemptsService } from './login-attempts.service';
import { SessionRevokeReason } from './refresh-session.constants';
import { RefreshSessionService } from './refresh-session.service';
import {
  AUTH_PROVIDER,
  PasswordRejectedError,
} from './ports/auth-provider.port';
import type { AuthProvider } from './ports/auth-provider.port';

export const TOKEN_TTL_MINUTES = 30;
export const EMAIL_TTL_MINUTES = 20;
export const PER_IDENTITY_PER_HOUR = 3;
export const GLOBAL_RESET_EMAILS_PER_HOUR = 20;
export const MAIL_NOT_CONFIGURED_CODE = 'MAIL_NOT_CONFIGURED';
export const PASSWORD_RESET_TOKEN_INVALID_CODE = 'PASSWORD_RESET_TOKEN_INVALID';
export const PASSWORD_RESET_REQUESTED_ACTION = 'PASSWORD_RESET_REQUESTED';
export const PASSWORD_RESET_COMPLETED_ACTION = 'PASSWORD_RESET_COMPLETED';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const TOKEN_BYTES = 32;
const WARNING_INTERVAL_MS = HOUR_MS;

export type PasswordRecoveryRequestMeta = {
  ip: string | null;
  userAgent: string | null;
};

type ActiveProfiles = {
  staff: Array<{ id: string; restaurantId: string }>;
  platformAdmin: { id: string } | null;
};

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function hasProfiles(profiles: ActiveProfiles): boolean {
  return profiles.staff.length > 0 || profiles.platformAdmin !== null;
}

function invalidTokenError(): BadRequestException {
  return new BadRequestException({
    message: 'El enlace no es válido o ya venció. Solicita uno nuevo.',
    code: PASSWORD_RESET_TOKEN_INVALID_CODE,
  });
}

@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger(PasswordRecoveryService.name);
  private readonly warnings = new IntervalGate(WARNING_INTERVAL_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly mailConfig: MailConfigService,
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProvider,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly audit: AuditService,
    private readonly refreshSessions: RefreshSessionService,
  ) {}

  request(
    dto: ForgotPasswordDto,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<{ accepted: true }> {
    if (!this.mail.enabled) {
      return Promise.reject(
        new ServiceUnavailableException({
          message:
            'La recuperación por correo no está disponible por ahora. Pide a tu administrador que restablezca tu contraseña.',
          code: MAIL_NOT_CONFIGURED_CODE,
        }),
      );
    }

    void this.deliver(dto, meta).catch(() => {
      this.logger.warn(
        'No se pudo procesar una solicitud de recuperación de contraseña.',
      );
    });

    return Promise.resolve({ accepted: true });
  }

  async deliver(
    dto: ForgotPasswordDto,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<void> {
    try {
      await this.issueToken(dto, meta);
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }

      this.warnMissingTable();
    }
  }

  async reset(
    dto: ResetPasswordDto,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<{ reset: true }> {
    const tokenHash = hashToken(dto.token);
    const authUserId = await this.consumeToken(tokenHash);
    const profiles = await this.findActiveProfiles(authUserId);

    if (!hasProfiles(profiles)) {
      throw invalidTokenError();
    }

    try {
      await this.authProvider.updatePassword(authUserId, dto.newPassword);
    } catch (error) {
      await this.restoreToken(tokenHash);

      if (error instanceof PasswordRejectedError) {
        throw new BadRequestException({
          message: 'La contraseña no es válida o es igual a la actual.',
          code: PASSWORD_REJECTED_CODE,
        });
      }

      throw error;
    }

    await this.afterPasswordChanged(authUserId, profiles, meta);

    return { reset: true };
  }

  private async issueToken(
    dto: ForgotPasswordDto,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<void> {
    const identity = await this.authProvider.findUserByEmail(dto.email);

    if (!identity?.email) {
      return;
    }

    const profiles = await this.findActiveProfiles(identity.authUserId);

    if (!hasProfiles(profiles)) {
      return;
    }

    const now = Date.now();
    const since = new Date(now - HOUR_MS);
    const recentEmails = await this.prisma.emailOutbox.count({
      where: { template: 'PASSWORD_RESET', createdAt: { gte: since } },
    });

    if (recentEmails >= GLOBAL_RESET_EMAILS_PER_HOUR) {
      this.logger.warn(
        'Se alcanzó el tope global de correos de recuperación por hora.',
      );
      return;
    }

    const locale = dto.locale ?? 'es';
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const resetUrl = `${this.mailConfig.uiPublicUrl}/${locale}/restablecer#token=${token}`;
    const to = identity.email;

    const issued = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`password-reset:${identity.authUserId}`}))`;

      const recentTokens = await tx.passwordResetToken.count({
        where: { authUserId: identity.authUserId, createdAt: { gte: since } },
      });

      if (recentTokens >= PER_IDENTITY_PER_HOUR) {
        return false;
      }

      await tx.passwordResetToken.create({
        data: {
          authUserId: identity.authUserId,
          tokenHash: hashToken(token),
          expiresAt: new Date(now + TOKEN_TTL_MINUTES * MINUTE_MS),
        },
      });

      const queued = await this.mail.enqueue(
        {
          template: 'PASSWORD_RESET',
          to,
          locale,
          payload: { resetUrl, expiresMinutes: TOKEN_TTL_MINUTES },
          expiresAt: new Date(now + EMAIL_TTL_MINUTES * MINUTE_MS),
        },
        tx,
      );

      if (!queued.queued) {
        throw new Error('No se pudo encolar el correo de recuperación.');
      }

      await this.recordAudit(
        tx,
        PASSWORD_RESET_REQUESTED_ACTION,
        profiles,
        meta,
      );

      return true;
    });

    if (!issued) {
      return;
    }

    this.mail.kick();

    await this.prisma.passwordResetToken.deleteMany({
      where: { expiresAt: { lt: new Date(now - DAY_MS) } },
    });
  }

  private async consumeToken(tokenHash: string): Promise<string> {
    let rows: Array<{ authUserId: string }>;

    try {
      rows = await this.prisma.$queryRaw<Array<{ authUserId: string }>>(
        Prisma.sql`
          UPDATE password_reset_tokens
          SET used_at = now()
          WHERE token_hash = ${tokenHash}
            AND used_at IS NULL
            AND expires_at > now()
          RETURNING auth_user_id::text AS "authUserId"
        `,
      );
    } catch (error) {
      if (isMissingTableError(error)) {
        this.warnMissingTable();
        throw invalidTokenError();
      }

      throw error;
    }

    if (rows.length === 0) {
      throw invalidTokenError();
    }

    return rows[0].authUserId;
  }

  private async restoreToken(tokenHash: string): Promise<void> {
    try {
      await this.prisma.passwordResetToken.updateMany({
        where: { tokenHash },
        data: { usedAt: null },
      });
    } catch {
      this.logger.error(
        'No se pudo restaurar un token de recuperación tras un fallo del proveedor de identidad.',
      );
    }
  }

  private async afterPasswordChanged(
    authUserId: string,
    profiles: ActiveProfiles,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<void> {
    await this.bestEffort('cerrar las sesiones abiertas', async () => {
      await this.refreshSessions.revokeAllForAuthUser(
        authUserId,
        SessionRevokeReason.PASSWORD_RESET,
      );
    });
    await this.bestEffort('invalidar los otros enlaces', async () => {
      await this.prisma.passwordResetToken.updateMany({
        where: { authUserId, usedAt: null },
        data: { usedAt: new Date() },
      });
    });
    await this.bestEffort('levantar el bloqueo de ingreso', async () => {
      const identity = await this.authProvider.getUserById(authUserId);

      if (identity?.email) {
        await this.loginAttempts.clear(identity.email);
      }
    });
    await this.bestEffort('auditar el restablecimiento', () =>
      this.recordAudit(null, PASSWORD_RESET_COMPLETED_ACTION, profiles, meta),
    );
  }

  private async bestEffort(
    step: string,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      await run();
    } catch {
      this.logger.error(`La contraseña cambió pero no se pudo ${step}.`);
    }
  }

  private async recordAudit(
    client: AuditClient | null,
    action: string,
    profiles: ActiveProfiles,
    meta: PasswordRecoveryRequestMeta,
  ): Promise<void> {
    const common = {
      branchId: null,
      actorRole: null,
      action,
      after: { via: 'EMAIL' },
      ip: meta.ip,
      userAgent: meta.userAgent,
    };

    for (const staff of profiles.staff) {
      await this.audit.record(client, {
        ...common,
        restaurantId: staff.restaurantId,
        actorStaffUserId: staff.id,
        entityType: 'StaffUser',
        entityId: staff.id,
      });
    }

    if (profiles.platformAdmin) {
      await this.audit.record(client, {
        ...common,
        restaurantId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: profiles.platformAdmin.id,
        entityType: 'PlatformAdmin',
        entityId: profiles.platformAdmin.id,
      });
    }
  }

  private async findActiveProfiles(
    authUserId: string,
  ): Promise<ActiveProfiles> {
    const [staff, platformAdmin] = await Promise.all([
      this.prisma.staffUser.findMany({
        where: {
          authUserId,
          status: StaffUserStatus.ACTIVE,
          restaurant: { status: RestaurantStatus.ACTIVE },
        },
        select: { id: true, restaurantId: true },
      }),
      this.prisma.platformAdmin.findFirst({
        where: { authUserId, status: PlatformAdminStatus.ACTIVE },
        select: { id: true },
      }),
    ]);

    return { staff, platformAdmin };
  }

  private warnMissingTable(): void {
    if (this.warnings.allow('table-missing')) {
      this.logger.warn(
        'Las tablas de recuperación de contraseña no existen en la base de datos: aplica la migración.',
      );
    }
  }
}
