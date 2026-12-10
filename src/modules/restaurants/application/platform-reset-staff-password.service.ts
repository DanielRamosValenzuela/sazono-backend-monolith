import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  PlatformAdminStatus,
  PlatformRole,
  StaffUserStatus,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { platformOwnerRequiredError } from '../../../common/platform-access/platform-access.service';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginAttemptsService } from '../../auth/application/login-attempts.service';
import {
  AUTH_PROVIDER,
  PasswordRejectedError,
} from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { SessionRevokeReason } from '../../auth/application/refresh-session.constants';
import { RefreshSessionService } from '../../auth/application/refresh-session.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { RequestMeta } from '../../auth/interfaces/request-meta.interface';
import { MailService } from '../../mail/application/mail.service';
import { PASSWORD_REJECTED_CODE } from '../../staff/application/reset-staff-password.service';
import {
  assertIdentityBelongsOnlyToRestaurant,
  generateTemporaryPassword,
} from '../../staff/application/staff-credential-reset';
import type {
  PlatformStaffPasswordResetDto,
  PlatformStaffPasswordResetResponseDto,
} from '../presentation/http/dto/platform-staff-password-reset.dto';

export const PLATFORM_STAFF_PASSWORD_RESET_ACTION =
  'PLATFORM_STAFF_PASSWORD_RESET';
export const PLATFORM_STAFF_PASSWORD_RESET_EVENT =
  'platform.staff.password_reset';
export const STAFF_RESET_EMAIL_MISMATCH_CODE = 'STAFF_RESET_EMAIL_MISMATCH';
export const STAFF_RESET_USER_INACTIVE_CODE = 'STAFF_RESET_USER_INACTIVE';

const NOTICE_TTL_MS = 24 * 60 * 60 * 1000;

const sameEmail = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

@Injectable()
export class PlatformResetStaffPasswordService {
  private readonly logger = new Logger(PlatformResetStaffPasswordService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly loginAttempts: LoginAttemptsService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly refreshSessions: RefreshSessionService,
    private readonly mail: MailService,
  ) {}

  async execute(
    authUser: JwtPayload,
    restaurantId: string,
    staffUserId: string,
    dto: PlatformStaffPasswordResetDto,
    meta: RequestMeta,
  ): Promise<PlatformStaffPasswordResetResponseDto> {
    await this.assertActiveOwner(authUser);

    const target = await this.prisma.staffUser.findFirst({
      where: { id: staffUserId, restaurantId },
      select: { id: true, authUserId: true, status: true },
    });

    if (!target) {
      throw new NotFoundException({
        message: 'El usuario no existe en este restaurante.',
        code: 'STAFF_USER_NOT_FOUND',
      });
    }

    if (target.status !== StaffUserStatus.ACTIVE) {
      throw new ConflictException({
        message:
          'El usuario no está activo. Actívalo antes de restablecer su acceso.',
        code: STAFF_RESET_USER_INACTIVE_CODE,
      });
    }

    await assertIdentityBelongsOnlyToRestaurant(
      this.prisma,
      target.authUserId,
      restaurantId,
    );

    const identity = await this.authProvider.getUserById(target.authUserId);
    const email = identity?.email ?? null;

    if (!email || !sameEmail(email, dto.confirmEmail)) {
      throw new BadRequestException({
        message: 'El correo de confirmación no coincide con el de la cuenta.',
        code: STAFF_RESET_EMAIL_MISMATCH_CODE,
      });
    }

    await this.auditService.record(
      null,
      {
        restaurantId,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: authUser.profileId,
        actorRole: null,
        action: PLATFORM_STAFF_PASSWORD_RESET_ACTION,
        entityType: 'StaffUser',
        entityId: target.id,
        after: { method: 'TEMPORARY_PASSWORD' },
        reason: dto.reason,
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
      { failClosed: true },
    );

    const temporaryPassword = generateTemporaryPassword();

    try {
      await this.authProvider.updatePassword(
        target.authUserId,
        temporaryPassword,
      );
    } catch (error) {
      if (error instanceof PasswordRejectedError) {
        throw new BadRequestException({
          message: 'La contraseña no es válida o es igual a la actual.',
          code: PASSWORD_REJECTED_CODE,
        });
      }

      throw error;
    }

    await this.refreshSessions.revokeAllForAuthUser(
      target.authUserId,
      SessionRevokeReason.PASSWORD_RESET,
    );
    await this.bestEffort('invalidar los enlaces de recuperación', async () => {
      await this.prisma.passwordResetToken.updateMany({
        where: { authUserId: target.authUserId, usedAt: null },
        data: { usedAt: new Date() },
      });
    });
    await this.bestEffort('levantar el bloqueo de ingreso', () =>
      this.loginAttempts.clear(email),
    );

    this.logger.log({
      event: PLATFORM_STAFF_PASSWORD_RESET_EVENT,
      platformAdminId: authUser.profileId,
      restaurantId,
      staffUserId: target.id,
    });

    await this.notifyMailbox(email);

    return { staffUserId: target.id, email, temporaryPassword };
  }

  private async assertActiveOwner(authUser: JwtPayload): Promise<void> {
    const admin = await this.prisma.platformAdmin.findFirst({
      where: { id: authUser.profileId, authUserId: authUser.sub },
      select: { status: true, role: true },
    });

    if (
      admin?.status !== PlatformAdminStatus.ACTIVE ||
      admin.role !== PlatformRole.OWNER
    ) {
      throw platformOwnerRequiredError();
    }
  }

  private async bestEffort(
    step: string,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      await run();
    } catch (error) {
      if (!isMissingTableError(error)) {
        this.logger.error(`La contraseña cambió pero no se pudo ${step}.`);
      }
    }
  }

  private async notifyMailbox(email: string): Promise<void> {
    try {
      await this.mail.enqueue({
        template: 'PLATFORM_PASSWORD_RESET_NOTICE',
        to: email,
        locale: 'es',
        payload: {},
        expiresAt: new Date(Date.now() + NOTICE_TTL_MS),
      });
    } catch {
      this.logger.warn(
        'No se pudo encolar el aviso de contraseña restablecida por la plataforma.',
      );
    }
  }
}
