import type { PlatformRole } from '@prisma/client';
import type { LoginProfileType } from '../dto/login.dto';

export interface ImpersonationClaim {
  sessionId: string;
  platformAdminId: string;
}

export interface JwtPayload {
  sub: string;
  profileType: LoginProfileType;
  profileId: string;
  restaurantId?: string;
  platformRole?: PlatformRole;
  pwdAt?: number;
  iat?: number;
  sid?: string;
  imp?: ImpersonationClaim;
}

export interface RefreshTokenPayload extends JwtPayload {
  type: 'refresh';
  jti?: string;
}
