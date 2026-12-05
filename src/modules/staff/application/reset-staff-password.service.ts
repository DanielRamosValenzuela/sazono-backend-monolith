import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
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
import type {
  ResetStaffPasswordDto,
  ResetStaffPasswordResponseDto,
} from '../presentation/http/dto/staff.dto';
import { findManageableStaffUser } from './find-manageable-staff-user';

export const SHARED_IDENTITY_CODE = 'STAFF_IDENTITY_SHARED';
export const PASSWORD_REJECTED_CODE = 'PASSWORD_REJECTED';

const GENERATED_PASSWORD_LENGTH = 12;
const GENERATED_PASSWORD_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generatePassword(): string {
  let password: string;

  do {
    password = Array.from(
      { length: GENERATED_PASSWORD_LENGTH },
      () =>
        GENERATED_PASSWORD_ALPHABET[
          randomInt(GENERATED_PASSWORD_ALPHABET.length)
        ],
    ).join('');
  } while (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password)
  );

  return password;
}

@Injectable()
export class ResetStaffPasswordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly loginAttempts: LoginAttemptsService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly refreshSessions: RefreshSessionService,
  ) {}

  async execute(
    authUser: JwtPayload,
    staffUserId: string,
    dto: ResetStaffPasswordDto,
  ): Promise<ResetStaffPasswordResponseDto> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para administrar usuarios internos.',
      );
    }

    const target = await findManageableStaffUser(
      this.prisma,
      context,
      staffUserId,
      { allowSelf: false },
    );

    await this.assertIdentityBelongsOnlyToThisRestaurant(
      target.authUserId,
      context.restaurantId,
    );

    const generated = dto.newPassword === undefined;
    const password = dto.newPassword ?? generatePassword();

    try {
      await this.authProvider.updatePassword(target.authUserId, password);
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

    const identity = await this.authProvider.getUserById(target.authUserId);

    if (identity?.email) {
      await this.loginAttempts.clear(identity.email);
    }

    await this.auditService.record(null, {
      restaurantId: context.restaurantId,
      branchId: null,
      actorStaffUserId: context.staffUserId,
      actorRole: Role.ADMIN,
      action: 'STAFF_PASSWORD_RESET',
      entityType: 'StaffUser',
      entityId: target.id,
      after: { generated },
    });

    return {
      staffUserId: target.id,
      temporaryPassword: generated ? password : null,
    };
  }

  private async assertIdentityBelongsOnlyToThisRestaurant(
    authUserId: string,
    restaurantId: string,
  ): Promise<void> {
    const [otherRestaurants, platformProfiles] = await Promise.all([
      this.prisma.staffUser.count({
        where: {
          authUserId,
          restaurantId: { not: restaurantId },
        },
      }),
      this.prisma.platformAdmin.count({ where: { authUserId } }),
    ]);

    if (otherRestaurants > 0 || platformProfiles > 0) {
      throw new ConflictException({
        message:
          'Esta cuenta también pertenece a otro restaurante. La persona debe cambiar su contraseña desde su propio perfil.',
        code: SHARED_IDENTITY_CODE,
      });
    }
  }
}
