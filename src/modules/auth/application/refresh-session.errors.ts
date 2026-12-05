import { UnauthorizedException } from '@nestjs/common';
import {
  REFRESH_TOKEN_INVALID_CODE,
  REFRESH_TOKEN_INVALID_MESSAGE,
  REFRESH_TOKEN_REUSED_CODE,
  REFRESH_TOKEN_REUSED_MESSAGE,
  SESSION_REVOKED_CODE,
  SESSION_REVOKED_MESSAGE,
} from './refresh-session.constants';

function codedUnauthorized(code: string, message: string) {
  return new UnauthorizedException({
    statusCode: 401,
    code,
    error: 'Unauthorized',
    message,
  });
}

export const sessionRevokedError = () =>
  codedUnauthorized(SESSION_REVOKED_CODE, SESSION_REVOKED_MESSAGE);

export const refreshTokenInvalidError = () =>
  codedUnauthorized(REFRESH_TOKEN_INVALID_CODE, REFRESH_TOKEN_INVALID_MESSAGE);

export const refreshTokenReusedError = () =>
  codedUnauthorized(REFRESH_TOKEN_REUSED_CODE, REFRESH_TOKEN_REUSED_MESSAGE);
