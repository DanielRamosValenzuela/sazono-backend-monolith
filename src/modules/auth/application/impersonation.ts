import type { JwtPayload } from '../interfaces/jwt-payload.interface';

export const IMPERSONATION_REDACTED = '[oculto]';

export const SUPPORT_SESSION_STAFF_ID = '00000000-0000-0000-0000-000000000000';

export const hiddenInSupportSession = (
  authUser: Pick<JwtPayload, 'imp'>,
  value: string,
): string => (authUser.imp ? IMPERSONATION_REDACTED : value);
