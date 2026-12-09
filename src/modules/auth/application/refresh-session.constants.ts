import type { Prisma } from '@prisma/client';

export const REFRESH_REUSE_GRACE_MS = 120_000;

export const SESSION_REVOKED_CODE = 'SESSION_REVOKED';
export const REFRESH_TOKEN_INVALID_CODE = 'REFRESH_TOKEN_INVALID';
export const REFRESH_TOKEN_REUSED_CODE = 'REFRESH_TOKEN_REUSED';

export const SESSION_REVOKED_MESSAGE =
  'Tu sesión fue cerrada. Inicia sesión de nuevo.';
export const REFRESH_TOKEN_INVALID_MESSAGE =
  'Tu sesión no es válida o expiró. Inicia sesión de nuevo.';
export const REFRESH_TOKEN_REUSED_MESSAGE =
  'Detectamos un uso repetido de tu sesión y la cerramos por seguridad. Inicia sesión de nuevo.';

export const SessionRevokeReason = {
  LOGOUT: 'LOGOUT',
  LOGOUT_ALL: 'LOGOUT_ALL',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  ROLE_CHANGED: 'ROLE_CHANGED',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  PASSWORD_RESET: 'PASSWORD_RESET',
  REUSE_DETECTED: 'REUSE_DETECTED',
} as const;

export type SessionRevokeReason =
  (typeof SessionRevokeReason)[keyof typeof SessionRevokeReason];

export type SessionProfileType = 'staff' | 'platform_admin';

export type SessionSqlClient = Pick<
  Prisma.TransactionClient,
  '$queryRaw' | '$executeRaw'
>;

export const REVOKED_SID_TTL_MS = 24 * 60 * 60 * 1000;
export const REVOKED_SID_MAX_ENTRIES = 10_000;
export const PURGE_MIN_INTERVAL_MS = 60 * 60 * 1000;
export const AVAILABILITY_RETRY_MS = 30_000;
