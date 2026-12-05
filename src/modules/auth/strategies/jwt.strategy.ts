import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { RefreshSessionService } from '../application/refresh-session.service';
import { sessionRevokedError } from '../application/refresh-session.errors';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly sessions: RefreshSessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('JWT_ACCESS_TOKEN_SECRET') ?? 'change-me',
    });
  }

  validate(payload: JwtPayload & { type?: unknown }): JwtPayload {
    if (payload.type !== undefined) {
      throw new UnauthorizedException();
    }

    if (payload.sid && this.sessions.isDenied(payload.sid)) {
      throw sessionRevokedError();
    }

    return payload;
  }
}
