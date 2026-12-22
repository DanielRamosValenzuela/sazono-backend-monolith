import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import {
  BranchStatus,
  PlatformAdminStatus,
  Prisma,
  RestaurantStatus,
  Role,
  StaffUserStatus,
  type PlatformAdmin,
} from '@prisma/client';
import type { StringValue } from 'ms';
import {
  ACCOUNT_DISABLED_CODE,
  ACCOUNT_DISABLED_MESSAGE,
  RESTAURANT_INACTIVE_CODE,
  RESTAURANT_INACTIVE_MESSAGE,
} from '../../common/branch-access/branch-access.service';
import { isOwnerOfAllBranches } from '../../common/branch-access/restaurant-owner';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { LoginAttemptsService } from './application/login-attempts.service';
import {
  isWeakPin,
  WEAK_PIN_CODE,
  WEAK_PIN_MESSAGE,
} from './application/pin-strength';
import {
  AUTH_PROVIDER,
  PasswordRejectedError,
} from './application/ports/auth-provider.port';
import { SessionRevokeReason } from './application/refresh-session.constants';
import { refreshTokenInvalidError } from './application/refresh-session.errors';
import { RefreshSessionService } from './application/refresh-session.service';
import type {
  AuthenticatedIdentity,
  AuthProvider,
} from './application/ports/auth-provider.port';
import {
  AuthResponseDto,
  AuthenticatedProfileDto,
} from './dto/auth-response.dto';
import type { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto, LoginProfileType } from './dto/login.dto';
import type { PinLoginDto, SetPinDto } from './dto/pin.dto';
import {
  JwtPayload,
  RefreshTokenPayload,
} from './interfaces/jwt-payload.interface';
import {
  EMPTY_REQUEST_META,
  type RequestMeta,
} from './interfaces/request-meta.interface';

type PlatformAdminRecord = PlatformAdmin;
type StaffUserRecord = Prisma.StaffUserGetPayload<{
  include: {
    restaurant: {
      select: {
        status: true;
        slug: true;
        _count: { select: { branches: true } };
      };
    };
    branchRoles: {
      include: {
        branch: true;
      };
    };
  };
}>;

interface SignedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  expiresAt: string;
  refreshJti?: string;
  refreshExpiresAt?: Date;
}

interface DisabledProfiles {
  platformAdmin: boolean;
  staffInScope: boolean;
}

const MAX_USER_AGENT_LENGTH = 300;

const DEFAULT_REFRESH_TOKEN_SECRET = 'change-me-refresh';
const DEFAULT_REFRESH_TOKEN_EXPIRES_IN = '30d' as StringValue;

const STAFF_PROFILE_INCLUDE = {
  restaurant: {
    select: {
      status: true,
      slug: true,
      _count: {
        select: { branches: { where: { status: BranchStatus.ACTIVE } } },
      },
    },
  },
  branchRoles: { include: { branch: true } },
} as const;

export const PIN_SALT_ROUNDS = 12;
export const STAFF_PASSWORD_CHANGED_ACTION = 'STAFF_PASSWORD_CHANGED';
const PIN_FRESH_PASSWORD_WINDOW_SECONDS = 10 * 60;
const PIN_MAX_FAILED_ATTEMPTS = 5;
const PIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000;
export const APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS = 20;

export type PinOutcome = 'OK' | 'INVALID' | 'LOCKED';

export type PinVerification = {
  outcome: PinOutcome;
  attemptsRemaining?: number;
  lockedUntil?: Date;
  retryAfterSeconds?: number;
};

type PinReservation = { attempts: number; lockedUntil: Date | null };

function pinLockRetryAfterSeconds(lockedUntil: Date | null): number {
  const remainingMs = lockedUntil
    ? lockedUntil.getTime() - Date.now()
    : PIN_LOCKOUT_DURATION_MS;

  return Math.max(
    1,
    Math.ceil(Math.min(remainingMs, PIN_LOCKOUT_DURATION_MS) / 1000),
  );
}

export type StaffPinSubject = {
  id: string;
  pinHash: string | null;
  pinFailedAttempts: number;
  pinLockedUntil: Date | null;
  approvalPinFailedAttempts: number;
  approvalPinLockedUntil: Date | null;
};

export type PinScope = 'LOGIN' | 'APPROVAL';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly auditService: AuditService,
    private readonly sessions: RefreshSessionService,
  ) {}

  async login(
    loginDto: LoginDto,
    meta: RequestMeta = EMPTY_REQUEST_META,
  ): Promise<AuthResponseDto> {
    await this.loginAttempts.reserve(loginDto.email);

    const [authenticatedIdentity, resolvedRestaurantId] = await Promise.all([
      this.signInReleasingOnOutage(loginDto.email, loginDto.password),
      this.resolveRestaurantIdFromSlug(loginDto.restaurantSlug),
    ]);

    if (!authenticatedIdentity) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        error: 'Unauthorized',
        message: 'Credenciales inválidas.',
      });
    }

    await this.loginAttempts.clear(loginDto.email);

    const profile = await this.resolveProfileFromAuthUserId(
      authenticatedIdentity.authUserId,
      authenticatedIdentity.email ?? loginDto.email,
      loginDto,
      resolvedRestaurantId,
    );

    const payload: JwtPayload = {
      sub: authenticatedIdentity.authUserId,
      profileType: profile.profileType,
      profileId: profile.profileId,
      ...(profile.restaurantId ? { restaurantId: profile.restaurantId } : {}),
      ...(profile.platformRole ? { platformRole: profile.platformRole } : {}),
      pwdAt: Math.floor(Date.now() / 1000),
    };

    const { accessToken, refreshToken, expiresIn, expiresAt } =
      await this.issueSession(payload, meta);

    this.purgeExpiredSessions();

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn,
      expiresAt,
      user: profile,
    };
  }

  async refresh(
    refreshToken: string,
    meta: RequestMeta = EMPTY_REQUEST_META,
  ): Promise<AuthResponseDto> {
    const decodedPayload = await this.verifyRefreshToken(refreshToken);

    const profile = await this.getCurrentUser(decodedPayload);

    const payload: JwtPayload = {
      sub: decodedPayload.sub,
      profileType: decodedPayload.profileType,
      profileId: decodedPayload.profileId,
      ...(decodedPayload.restaurantId
        ? { restaurantId: decodedPayload.restaurantId }
        : {}),
      ...(profile.platformRole ? { platformRole: profile.platformRole } : {}),
    };

    const {
      accessToken,
      refreshToken: newRefreshToken,
      expiresIn,
      expiresAt,
    } = await this.rotateSession(decodedPayload, payload, meta);

    return {
      accessToken,
      refreshToken: newRefreshToken,
      tokenType: 'Bearer',
      expiresIn,
      expiresAt,
      user: profile,
    };
  }

  async logout(refreshToken: string): Promise<void> {
    let sessionId: string | undefined;

    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        refreshToken,
        { secret: this.refreshTokenSecret(), ignoreExpiration: true },
      );

      if (payload.type === 'refresh') {
        sessionId = payload.sid;
      }
    } catch {
      return;
    }

    if (!sessionId) {
      return;
    }

    try {
      await this.sessions.revokeFamily(sessionId, SessionRevokeReason.LOGOUT);
    } catch (error) {
      this.logger.error(
        `No se pudo cerrar la sesión ${sessionId}: ${this.describeError(error)}`,
      );
    }
  }

  async logoutAll(user: JwtPayload, meta: RequestMeta): Promise<void> {
    const revokedSessions = await this.sessions.revokeAllForAuthUser(
      user.sub,
      SessionRevokeReason.LOGOUT_ALL,
    );
    const isStaff = user.profileType === LoginProfileType.STAFF;

    if (isStaff) {
      await this.prisma.staffDeviceToken.deleteMany({
        where: { staffUser: { authUserId: user.sub } },
      });
    }

    await this.auditService.record(null, {
      restaurantId: user.restaurantId ?? null,
      branchId: null,
      actorStaffUserId: isStaff ? user.profileId : null,
      actorPlatformAdminId: isStaff ? null : user.profileId,
      actorRole: null,
      action: 'AUTH_LOGOUT_ALL',
      entityType: 'AuthSession',
      entityId: user.sub,
      after: { revokedSessions },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  async getCurrentUser(
    payload: JwtPayload,
    options?: { verifyFamily?: boolean },
  ): Promise<AuthenticatedProfileDto> {
    const [authenticatedIdentity, profileRecords] = await Promise.all([
      this.authProvider.getUserById(payload.sub),
      this.findProfileRecords(payload.sub),
      options?.verifyFamily && payload.sid
        ? this.sessions.assertFamilyActive(payload.sid)
        : undefined,
    ]);

    if (!authenticatedIdentity) {
      throw new UnauthorizedException('Sesion invalida.');
    }

    this.assertSessionNotRevoked(authenticatedIdentity, payload.iat);

    return this.resolveProfileFromRecords(
      authenticatedIdentity.authUserId,
      authenticatedIdentity.email ?? '',
      profileRecords,
      {
        email: authenticatedIdentity.email ?? '',
        password: '',
        profileType: payload.profileType,
      },
      payload.restaurantId,
      true,
    );
  }

  async changePassword(
    user: JwtPayload,
    dto: ChangePasswordDto,
    meta: RequestMeta = EMPTY_REQUEST_META,
  ): Promise<AuthResponseDto> {
    const identity = await this.verifyCurrentPassword(
      user,
      dto.currentPassword,
    );

    const profile = await this.getCurrentUser(user);

    try {
      await this.authProvider.updatePassword(
        identity.authUserId,
        dto.newPassword,
      );
    } catch (error) {
      if (error instanceof PasswordRejectedError) {
        throw new BadRequestException({
          message: 'La nueva contraseña no es válida o es igual a la actual.',
          code: 'PASSWORD_REJECTED',
        });
      }

      throw error;
    }

    await this.sessions.revokeAllForAuthUser(
      identity.authUserId,
      SessionRevokeReason.PASSWORD_CHANGED,
    );

    if (user.profileType === LoginProfileType.STAFF) {
      await this.auditService.record(null, {
        restaurantId: user.restaurantId ?? null,
        branchId: null,
        actorStaffUserId: user.profileId,
        actorRole: null,
        action: STAFF_PASSWORD_CHANGED_ACTION,
        entityType: 'StaffUser',
        entityId: user.profileId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }

    const payload: JwtPayload = {
      sub: user.sub,
      profileType: user.profileType,
      profileId: user.profileId,
      ...(user.restaurantId ? { restaurantId: user.restaurantId } : {}),
      ...(profile.platformRole ? { platformRole: profile.platformRole } : {}),
    };
    const { accessToken, refreshToken, expiresIn, expiresAt } =
      await this.issueSession(payload, meta);

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn,
      expiresAt,
      user: profile,
    };
  }

  async setPin(user: JwtPayload, dto: SetPinDto): Promise<void> {
    if (user.profileType !== LoginProfileType.STAFF) {
      throw new ForbiddenException(
        'Solo un perfil staff puede configurar un PIN.',
      );
    }

    if (isWeakPin(dto.pin)) {
      throw new BadRequestException({
        message: WEAK_PIN_MESSAGE,
        code: WEAK_PIN_CODE,
      });
    }

    const staffUser = await this.prisma.staffUser.findUnique({
      where: { id: user.profileId },
      select: { id: true, restaurantId: true, status: true, pinHash: true },
    });

    if (!staffUser || staffUser.status !== StaffUserStatus.ACTIVE) {
      throw this.accountDisabledError();
    }

    const replacesPin = staffUser.pinHash !== null;

    if (replacesPin && !this.hasFreshPasswordProof(user)) {
      if (!dto.currentPassword) {
        throw new BadRequestException({
          message: 'Ingresa tu contraseña actual para cambiar el PIN.',
          code: 'CURRENT_PASSWORD_REQUIRED',
        });
      }

      await this.verifyCurrentPassword(user, dto.currentPassword);
    }

    const pinHash = await bcrypt.hash(dto.pin, PIN_SALT_ROUNDS);

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.staffUser.updateMany({
        where: { id: staffUser.id, status: StaffUserStatus.ACTIVE },
        data: {
          pinHash,
          pinSetAt: new Date(),
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          approvalPinFailedAttempts: 0,
          approvalPinLockedUntil: null,
        },
      });

      if (updated.count === 0) {
        throw this.accountDisabledError();
      }

      await this.auditService.record(tx, {
        restaurantId: staffUser.restaurantId,
        branchId: null,
        actorStaffUserId: staffUser.id,
        actorRole: null,
        action: replacesPin ? 'PIN_CHANGED' : 'PIN_SET',
        entityType: 'StaffUser',
        entityId: staffUser.id,
      });
    });
  }

  async loginWithPin(
    dto: PinLoginDto,
    meta: RequestMeta = EMPTY_REQUEST_META,
  ): Promise<AuthResponseDto> {
    const staffUser = await this.prisma.staffUser.findUnique({
      where: {
        id: dto.staffUserId,
      },
      include: STAFF_PROFILE_INCLUDE,
    });

    if (
      !staffUser ||
      staffUser.status !== StaffUserStatus.ACTIVE ||
      !staffUser.pinHash
    ) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'PIN_INVALID',
        error: 'Unauthorized',
        message: 'PIN inválido.',
      });
    }

    const pinResult = await this.verifyStaffPin(staffUser, dto.pin, 'LOGIN');

    if (pinResult.outcome === 'LOCKED' || pinResult.lockedUntil) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'PIN_LOCKED',
        error: 'Unauthorized',
        message:
          'PIN bloqueado temporalmente por demasiados intentos fallidos. Inténtalo más tarde o entra con tu contraseña.',
        attemptsRemaining: 0,
        retryAfterSeconds:
          pinResult.retryAfterSeconds ?? pinLockRetryAfterSeconds(null),
        ...(pinResult.lockedUntil
          ? { lockedUntil: pinResult.lockedUntil.toISOString() }
          : {}),
      });
    }

    if (pinResult.outcome === 'INVALID') {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'PIN_INVALID',
        error: 'Unauthorized',
        message: 'PIN inválido.',
        ...(pinResult.attemptsRemaining === undefined
          ? {}
          : { attemptsRemaining: pinResult.attemptsRemaining }),
      });
    }

    if (staffUser.restaurant.status !== RestaurantStatus.ACTIVE) {
      throw this.restaurantInactiveError(false);
    }

    const authenticatedIdentity = await this.authProvider.getUserById(
      staffUser.authUserId,
    );

    if (!authenticatedIdentity) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'PIN_INVALID',
        error: 'Unauthorized',
        message: 'PIN inválido.',
      });
    }

    const profile = this.mapStaffUser(
      staffUser.authUserId,
      authenticatedIdentity.email ?? '',
      staffUser,
    );

    const payload: JwtPayload = {
      sub: staffUser.authUserId,
      profileType: LoginProfileType.STAFF,
      profileId: staffUser.id,
      restaurantId: staffUser.restaurantId,
    };

    const { accessToken, refreshToken, expiresIn, expiresAt } =
      await this.issueSession(payload, meta);

    this.purgeExpiredSessions();

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn,
      expiresAt,
      user: profile,
    };
  }

  async verifyStaffPin(
    staffUser: StaffPinSubject,
    pin: string,
    scope: PinScope,
  ): Promise<PinVerification> {
    if (!staffUser.pinHash) {
      return { outcome: 'INVALID' };
    }

    const lockedUntil =
      scope === 'LOGIN'
        ? staffUser.pinLockedUntil
        : staffUser.approvalPinLockedUntil;

    if (lockedUntil && lockedUntil > new Date()) {
      return {
        outcome: 'LOCKED',
        lockedUntil,
        retryAfterSeconds: pinLockRetryAfterSeconds(lockedUntil),
      };
    }

    const reservation = await this.reservePinAttempt(staffUser.id, scope);

    if (!reservation) {
      return {
        outcome: 'LOCKED',
        retryAfterSeconds: pinLockRetryAfterSeconds(null),
      };
    }

    const isValidPin = await bcrypt.compare(pin, staffUser.pinHash);

    if (!isValidPin) {
      const tripped =
        reservation.lockedUntil && reservation.lockedUntil > new Date()
          ? reservation.lockedUntil
          : null;
      const maxAttempts =
        scope === 'LOGIN'
          ? PIN_MAX_FAILED_ATTEMPTS
          : APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS;

      return tripped
        ? {
            outcome: 'INVALID',
            attemptsRemaining: 0,
            lockedUntil: tripped,
            retryAfterSeconds: pinLockRetryAfterSeconds(tripped),
          }
        : {
            outcome: 'INVALID',
            attemptsRemaining: Math.max(0, maxAttempts - reservation.attempts),
          };
    }

    await this.prisma.staffUser.update({
      where: { id: staffUser.id },
      data:
        scope === 'LOGIN'
          ? { pinFailedAttempts: 0, pinLockedUntil: null }
          : { approvalPinFailedAttempts: 0, approvalPinLockedUntil: null },
    });

    await this.upgradePinHashCost(staffUser.id, pin, staffUser.pinHash);

    return { outcome: 'OK' };
  }

  private async upgradePinHashCost(
    staffUserId: string,
    pin: string,
    currentHash: string,
  ): Promise<void> {
    if (bcrypt.getRounds(currentHash) >= PIN_SALT_ROUNDS) {
      return;
    }

    try {
      await this.prisma.staffUser.updateMany({
        where: { id: staffUserId, pinHash: currentHash },
        data: { pinHash: await bcrypt.hash(pin, PIN_SALT_ROUNDS) },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo actualizar el costo del hash de PIN: ${error instanceof Error ? error.message : 'error desconocido'}`,
      );
    }
  }

  private async reservePinAttempt(
    staffUserId: string,
    scope: PinScope,
  ): Promise<PinReservation | null> {
    const attempts = Prisma.raw(
      scope === 'LOGIN'
        ? 'pin_failed_attempts'
        : 'approval_pin_failed_attempts',
    );
    const lockedUntil = Prisma.raw(
      scope === 'LOGIN' ? 'pin_locked_until' : 'approval_pin_locked_until',
    );

    const maxAttempts =
      scope === 'LOGIN'
        ? PIN_MAX_FAILED_ATTEMPTS
        : APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS;

    const rows = await this.prisma.$queryRaw<
      { attempts: number; locked_until: Date | null }[]
    >(Prisma.sql`
      UPDATE staff_users SET
        ${attempts} = CASE WHEN ${attempts} + 1 >= ${maxAttempts}::int THEN 0 ELSE ${attempts} + 1 END,
        ${lockedUntil} = CASE WHEN ${attempts} + 1 >= ${maxAttempts}::int THEN now() + (${PIN_LOCKOUT_DURATION_MS}::int * interval '1 millisecond') ELSE ${lockedUntil} END,
        updated_at = now()
      WHERE id = ${staffUserId}::uuid
        AND (${lockedUntil} IS NULL OR ${lockedUntil} <= now())
      RETURNING ${attempts} AS attempts, ${lockedUntil} AS locked_until
    `);

    return rows.length > 0
      ? { attempts: rows[0].attempts, lockedUntil: rows[0].locked_until }
      : null;
  }

  private async verifyCurrentPassword(
    user: JwtPayload,
    currentPassword: string,
  ): Promise<AuthenticatedIdentity> {
    const identity = await this.authProvider.getUserById(user.sub);

    if (!identity?.email) {
      throw new UnauthorizedException('Sesion invalida.');
    }

    await this.loginAttempts.reserve(identity.email);

    const verified = await this.signInReleasingOnOutage(
      identity.email,
      currentPassword,
    );

    if (verified?.authUserId !== identity.authUserId) {
      throw new BadRequestException({
        message: 'La contraseña actual no es correcta.',
        code: 'CURRENT_PASSWORD_INVALID',
      });
    }

    await this.loginAttempts.clear(identity.email);

    return identity;
  }

  private async signInReleasingOnOutage(
    email: string,
    password: string,
  ): Promise<AuthenticatedIdentity | null> {
    try {
      return await this.authProvider.signInWithPassword(email, password);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        await this.loginAttempts.release(email);
      }

      throw error;
    }
  }

  private hasFreshPasswordProof(user: JwtPayload): boolean {
    return (
      typeof user.pwdAt === 'number' &&
      Date.now() / 1000 - user.pwdAt <= PIN_FRESH_PASSWORD_WINDOW_SECONDS
    );
  }

  private accountDisabledError(): UnauthorizedException {
    return new UnauthorizedException({
      statusCode: 401,
      code: ACCOUNT_DISABLED_CODE,
      error: 'Unauthorized',
      message: ACCOUNT_DISABLED_MESSAGE,
    });
  }

  private refreshTokenSecret(): string {
    return (
      this.configService.get<string>('JWT_REFRESH_TOKEN_SECRET') ??
      DEFAULT_REFRESH_TOKEN_SECRET
    );
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private purgeExpiredSessions(): void {
    void (async () => {
      try {
        await this.sessions.purgeExpired();
      } catch (error) {
        this.logger.error(
          `No se pudieron purgar las sesiones vencidas: ${this.describeError(error)}`,
        );
      }
    })();
  }

  private async issueSession(
    payload: JwtPayload,
    meta: RequestMeta,
  ): Promise<SignedTokens> {
    if (!(await this.sessions.isAvailable())) {
      return this.signTokens(payload);
    }

    const familyId = randomUUID();
    const signed = await this.signTokens(payload, { familyId });

    await this.sessions.register({
      familyId,
      jti: signed.refreshJti ?? '',
      expiresAt: signed.refreshExpiresAt ?? new Date(),
      authUserId: payload.sub,
      profileType: payload.profileType,
      profileId: payload.profileId,
      restaurantId: payload.restaurantId ?? null,
      userAgent: meta.userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
    });

    return signed;
  }

  private async rotateSession(
    decoded: RefreshTokenPayload,
    payload: JwtPayload,
    meta: RequestMeta,
  ): Promise<SignedTokens> {
    if (!(await this.sessions.isAvailable())) {
      return this.signTokens(payload);
    }

    if (!decoded.sid || !decoded.jti) {
      return this.issueSession(payload, meta);
    }

    const signed = await this.signTokens(payload, {
      familyId: decoded.sid,
    });
    const rotated = await this.sessions.rotate({
      presentedJti: decoded.jti,
      newJti: signed.refreshJti ?? '',
      newExpiresAt: signed.refreshExpiresAt ?? new Date(),
    });

    if (!rotated) {
      await this.sessions.rejectRotation(decoded.jti, meta);
    }

    return signed;
  }

  private async signTokens(
    payload: JwtPayload,
    session?: { familyId: string },
  ): Promise<SignedTokens> {
    const expiresIn =
      this.configService.get<string>('JWT_ACCESS_TOKEN_EXPIRES_IN') ?? '15m';
    const refreshTokenExpiresIn = (this.configService.get<string>(
      'JWT_REFRESH_TOKEN_EXPIRES_IN',
    ) ?? DEFAULT_REFRESH_TOKEN_EXPIRES_IN) as StringValue;
    const claims = session ? { ...payload, sid: session.familyId } : payload;
    const refreshJti = session ? randomUUID() : undefined;

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(claims),
      this.jwtService.signAsync(
        { ...claims, type: 'refresh' },
        {
          secret: this.refreshTokenSecret(),
          expiresIn: refreshTokenExpiresIn,
          ...(refreshJti ? { jwtid: refreshJti } : {}),
        },
      ),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn,
      expiresAt: this.resolveAccessTokenExpiresAt(accessToken),
      ...(refreshJti
        ? {
            refreshJti,
            refreshExpiresAt: this.resolveRefreshTokenExpiresAt(refreshToken),
          }
        : {}),
    };
  }

  private async verifyRefreshToken(
    refreshToken: string,
  ): Promise<RefreshTokenPayload> {
    let payload: RefreshTokenPayload;

    try {
      payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        refreshToken,
        {
          secret: this.refreshTokenSecret(),
        },
      );
    } catch {
      throw refreshTokenInvalidError();
    }

    if (payload.type !== 'refresh') {
      throw refreshTokenInvalidError();
    }

    return payload;
  }

  private async resolveRestaurantIdFromSlug(
    restaurantSlug?: string,
  ): Promise<string | undefined> {
    if (!restaurantSlug) {
      return undefined;
    }

    const restaurant = await this.prisma.restaurant.findUnique({
      where: {
        slug: restaurantSlug.trim().toLowerCase(),
      },
      select: {
        id: true,
      },
    });

    if (!restaurant) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        error: 'Unauthorized',
        message: 'Credenciales inválidas.',
      });
    }

    return restaurant.id;
  }

  private resolveAccessTokenExpiresAt(accessToken: string): string {
    const decodedToken = this.jwtService.decode(accessToken);

    if (
      !decodedToken ||
      typeof decodedToken === 'string' ||
      typeof decodedToken.exp !== 'number'
    ) {
      throw new UnauthorizedException(
        'No se pudo calcular la expiracion del token.',
      );
    }

    return new Date(decodedToken.exp * 1000).toISOString();
  }

  private resolveRefreshTokenExpiresAt(refreshToken: string): Date {
    const decodedToken = this.jwtService.decode(refreshToken);

    if (
      !decodedToken ||
      typeof decodedToken === 'string' ||
      typeof decodedToken.exp !== 'number'
    ) {
      throw new UnauthorizedException(
        'No se pudo calcular la expiracion del token.',
      );
    }

    return new Date(decodedToken.exp * 1000);
  }

  private async resolveProfileFromAuthUserId(
    authUserId: string,
    email: string,
    loginDto: LoginDto,
    restaurantId?: string,
  ): Promise<AuthenticatedProfileDto> {
    const profileRecords = await this.findProfileRecords(authUserId);

    return this.resolveProfileFromRecords(
      authUserId,
      email,
      profileRecords,
      loginDto,
      restaurantId,
    );
  }

  private async findProfileRecords(authUserId: string): Promise<{
    platformAdmins: PlatformAdminRecord[];
    staffUsers: StaffUserRecord[];
  }> {
    const [platformAdmins, staffUsers] = await Promise.all([
      this.prisma.platformAdmin.findMany({
        where: {
          authUserId,
        },
      }),
      this.prisma.staffUser.findMany({
        where: {
          authUserId,
        },
        include: STAFF_PROFILE_INCLUDE,
      }),
    ]);

    return { platformAdmins, staffUsers };
  }

  private resolveProfileFromRecords(
    authUserId: string,
    email: string,
    records: {
      platformAdmins: PlatformAdminRecord[];
      staffUsers: StaffUserRecord[];
    },
    loginDto: LoginDto,
    restaurantId?: string,
    asSession = false,
  ): AuthenticatedProfileDto {
    const activePlatformAdmins = records.platformAdmins.filter(
      (platformAdmin) => platformAdmin.status === PlatformAdminStatus.ACTIVE,
    );

    const activeStaffUsers = records.staffUsers.filter(
      (staffUser) => staffUser.status === StaffUserStatus.ACTIVE,
    );

    const usableStaffUsers = activeStaffUsers.filter(
      (staffUser) => staffUser.restaurant.status === RestaurantStatus.ACTIVE,
    );

    if (
      restaurantId &&
      loginDto.profileType !== LoginProfileType.PLATFORM_ADMIN &&
      !usableStaffUsers.some(
        (staffUser) => staffUser.restaurantId === restaurantId,
      ) &&
      activeStaffUsers.some(
        (staffUser) => staffUser.restaurantId === restaurantId,
      )
    ) {
      throw this.restaurantInactiveError(asSession);
    }

    const disabled: DisabledProfiles = {
      platformAdmin: records.platformAdmins.some(
        (platformAdmin) =>
          platformAdmin.status === PlatformAdminStatus.DISABLED,
      ),
      staffInScope: records.staffUsers.some(
        (staffUser) =>
          staffUser.status === StaffUserStatus.DISABLED &&
          (!restaurantId || staffUser.restaurantId === restaurantId),
      ),
    };

    return this.resolveProfile(
      authUserId,
      email,
      activePlatformAdmins,
      usableStaffUsers,
      loginDto,
      restaurantId,
      disabled,
    );
  }

  private restaurantInactiveError(
    asSession: boolean,
  ): ForbiddenException | UnauthorizedException {
    const body = {
      message: RESTAURANT_INACTIVE_MESSAGE,
      code: RESTAURANT_INACTIVE_CODE,
    };

    return asSession
      ? new UnauthorizedException(body)
      : new ForbiddenException(body);
  }

  private assertSessionNotRevoked(
    identity: AuthenticatedIdentity,
    issuedAt: number | undefined,
  ): void {
    if (
      identity.sessionsValidAfter &&
      (issuedAt ?? 0) < identity.sessionsValidAfter
    ) {
      throw new UnauthorizedException('Sesion invalida.');
    }
  }

  private resolveProfile(
    authUserId: string,
    email: string,
    activePlatformAdmins: PlatformAdminRecord[],
    activeStaffUsers: StaffUserRecord[],
    loginDto: LoginDto,
    restaurantId: string | undefined,
    disabled: DisabledProfiles,
  ): AuthenticatedProfileDto {
    if (!loginDto.profileType && activePlatformAdmins.length > 0) {
      if (activeStaffUsers.length === 0) {
        return this.mapPlatformAdmin(
          authUserId,
          email,
          activePlatformAdmins[0],
        );
      }

      throw new BadRequestException(
        'La identidad puede entrar con mas de un perfil. Debes indicar profileType.',
      );
    }

    if (loginDto.profileType === LoginProfileType.PLATFORM_ADMIN) {
      const platformAdmin = activePlatformAdmins[0];

      if (!platformAdmin) {
        throw disabled.platformAdmin
          ? this.accountDisabledError()
          : new ForbiddenException(
              'La identidad no tiene un perfil platform admin activo.',
            );
      }

      return this.mapPlatformAdmin(authUserId, email, platformAdmin);
    }

    const selectedStaffUser = this.resolveStaffProfile(
      activeStaffUsers,
      restaurantId,
      disabled.staffInScope,
    );

    if (!selectedStaffUser) {
      if (activePlatformAdmins.length > 0) {
        throw new BadRequestException(
          'Debes indicar profileType=platform_admin o un perfil staff valido.',
        );
      }

      throw disabled.staffInScope
        ? this.accountDisabledError()
        : new ForbiddenException(
            'La identidad no tiene un perfil staff activo.',
          );
    }

    return this.mapStaffUser(authUserId, email, selectedStaffUser);
  }

  private mapPlatformAdmin(
    authUserId: string,
    email: string,
    platformAdmin: PlatformAdminRecord,
  ): AuthenticatedProfileDto {
    return {
      authIdentityId: authUserId,
      profileType: LoginProfileType.PLATFORM_ADMIN,
      profileId: platformAdmin.id,
      email,
      firstName: platformAdmin.firstName,
      lastName: platformAdmin.lastName,
      avatarUrl: platformAdmin.avatarUrl,
      phone: platformAdmin.phone,
      restaurantId: null,
      branchRoles: [],
      platformRole: platformAdmin.role,
    };
  }

  private mapStaffUser(
    authUserId: string,
    email: string,
    staffUser: StaffUserRecord,
  ): AuthenticatedProfileDto {
    return {
      authIdentityId: authUserId,
      profileType: LoginProfileType.STAFF,
      profileId: staffUser.id,
      email,
      firstName: staffUser.firstName,
      lastName: staffUser.lastName,
      avatarUrl: staffUser.avatarUrl,
      phone: staffUser.phone,
      restaurantId: staffUser.restaurantId,
      restaurantSlug: staffUser.restaurant.slug,
      hasPin: Boolean(staffUser.pinHash),
      isRestaurantOwner: this.isRestaurantOwner(staffUser),
      branchRoles: staffUser.branchRoles
        .filter((branchRole) => branchRole.status === 'ACTIVE')
        .map((branchRole) => ({
          branchId: branchRole.branchId,
          branchName: branchRole.branch.name,
          role: branchRole.role,
          branchStatus: branchRole.branch.status,
        })),
    };
  }

  private isRestaurantOwner(staffUser: StaffUserRecord): boolean {
    const adminBranches = new Map(
      staffUser.branchRoles
        .filter(
          (branchRole) =>
            branchRole.status === 'ACTIVE' && branchRole.role === Role.ADMIN,
        )
        .map((branchRole) => [branchRole.branchId, branchRole.branch.status]),
    );

    return isOwnerOfAllBranches({
      adminBranches: adminBranches.size,
      activeAdminBranches: [...adminBranches.values()].filter(
        (status) => status === BranchStatus.ACTIVE,
      ).length,
      activeBranches: staffUser.restaurant._count.branches,
    });
  }

  private resolveStaffProfile(
    staffUsers: StaffUserRecord[],
    restaurantId: string | undefined,
    disabledInScope: boolean,
  ) {
    if (staffUsers.length === 0) {
      return null;
    }

    if (restaurantId) {
      const matched = staffUsers.find(
        (staffUser) => staffUser.restaurantId === restaurantId,
      );

      if (!matched) {
        throw disabledInScope
          ? this.accountDisabledError()
          : new ForbiddenException(
              'La identidad no tiene acceso activo a ese restaurante.',
            );
      }

      return matched;
    }

    if (staffUsers.length > 1) {
      throw new BadRequestException(
        'La identidad tiene mas de un perfil staff. Debes indicar restaurantId.',
      );
    }

    return staffUsers[0];
  }
}
