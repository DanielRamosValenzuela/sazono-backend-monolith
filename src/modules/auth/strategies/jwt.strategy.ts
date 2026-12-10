import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JWT_ALGORITHM } from '../application/jwt-algorithm';
import { supportSessionEndedError } from '../application/impersonation.errors';
import { RefreshSessionService } from '../application/refresh-session.service';
import { sessionRevokedError } from '../application/refresh-session.errors';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

function isWellFormedSupportToken(payload: JwtPayload): boolean {
  const { imp } = payload;

  return (
    typeof imp === 'object' &&
    imp !== null &&
    typeof imp.sessionId === 'string' &&
    typeof imp.platformAdminId === 'string' &&
    typeof payload.restaurantId === 'string' &&
    payload.sid === imp.sessionId &&
    payload.profileId === imp.sessionId
  );
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly sessions: RefreshSessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      algorithms: [JWT_ALGORITHM],
      secretOrKey:
        configService.get<string>('JWT_ACCESS_TOKEN_SECRET') ?? 'change-me',
    });
  }

  validate(payload: JwtPayload & { type?: unknown }): JwtPayload {
    if (payload.type !== undefined) {
      throw new UnauthorizedException();
    }

    if (payload.imp !== undefined && !isWellFormedSupportToken(payload)) {
      throw new UnauthorizedException();
    }

    if (payload.sid && this.sessions.isDenied(payload.sid)) {
      throw payload.imp ? supportSessionEndedError() : sessionRevokedError();
    }

    return payload;
  }
}
