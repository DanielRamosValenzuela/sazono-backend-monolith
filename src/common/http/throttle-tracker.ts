import { createHash } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';

import { JWT_ALGORITHM } from '../../modules/auth/application/jwt-algorithm';

type TrackedRequest = {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  method?: string;
  originalUrl?: string;
  url?: string;
  body?: unknown;
};

const DEVICE_AUTHORIZATION = /^Device\s+(\S{20,200})$/;
const BEARER_AUTHORIZATION = /^Bearer\s+(\S{20,4096})$/i;
const REFRESH_TRACKED_ROUTE = /\/auth\/(?:refresh|logout)\/?$/;
const MAX_REFRESH_TOKEN_LENGTH = 4096;
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV6_GROUPS = 8;
const IPV6_PREFIX_GROUPS = 4;

export function ipBucket(ip: string): string {
  const mapped = IPV4_MAPPED.exec(ip);

  if (mapped) {
    return mapped[1];
  }

  if (!ip.includes(':')) {
    return ip;
  }

  const [head, tail] = ip.split('%')[0].split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = Math.max(
    IPV6_GROUPS - headGroups.length - tailGroups.length,
    0,
  );
  const groups =
    tail === undefined
      ? headGroups
      : [...headGroups, ...Array<string>(missing).fill('0'), ...tailGroups];
  const prefix = groups
    .slice(0, IPV6_PREFIX_GROUPS)
    .map((group) => parseInt(group, 16).toString(16));

  return `${prefix.join(':')}::/64`;
}

export function throttleTracker(req: TrackedRequest): string {
  const header = req.headers?.authorization;
  const token =
    typeof header === 'string'
      ? DEVICE_AUTHORIZATION.exec(header.trim())?.[1]
      : undefined;

  if (token) {
    return `device:${createHash('sha256').update(token).digest('hex').slice(0, 32)}`;
  }

  return req.ip ? ipBucket(req.ip) : 'unknown';
}

function verifiedProfileId(
  jwtService: JwtService,
  authorization: string | string[] | undefined,
): string | undefined {
  const token =
    typeof authorization === 'string'
      ? BEARER_AUTHORIZATION.exec(authorization.trim())?.[1]
      : undefined;

  if (!token) {
    return undefined;
  }

  try {
    const payload = jwtService.verify<{ profileId?: unknown; type?: unknown }>(
      token,
    );

    return typeof payload.profileId === 'string' && payload.type === undefined
      ? payload.profileId
      : undefined;
  } catch {
    return undefined;
  }
}

function verifiedRefreshProfileId(
  jwtService: JwtService,
  req: TrackedRequest,
): string | undefined {
  if (req.method?.toUpperCase() !== 'POST') {
    return undefined;
  }

  const path = (req.originalUrl ?? req.url ?? '').split('?')[0];

  if (!REFRESH_TRACKED_ROUTE.test(path)) {
    return undefined;
  }

  const token =
    req.body && typeof req.body === 'object'
      ? (req.body as { refreshToken?: unknown }).refreshToken
      : undefined;

  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > MAX_REFRESH_TOKEN_LENGTH
  ) {
    return undefined;
  }

  try {
    const payload = jwtService.verify<{ profileId?: unknown; type?: unknown }>(
      token,
    );

    return typeof payload.profileId === 'string' && payload.type === 'refresh'
      ? payload.profileId
      : undefined;
  } catch {
    return undefined;
  }
}

export function createThrottleTracker(
  accessTokenSecret: string,
  refreshTokenSecret?: string,
) {
  const verifyOptions = { algorithms: [JWT_ALGORITHM] };
  const jwtService = new JwtService({
    secret: accessTokenSecret,
    verifyOptions,
  });
  const refreshJwtService = refreshTokenSecret
    ? new JwtService({ secret: refreshTokenSecret, verifyOptions })
    : undefined;

  return (req: TrackedRequest): string => {
    const profileId =
      verifiedProfileId(jwtService, req.headers?.authorization) ??
      (refreshJwtService
        ? verifiedRefreshProfileId(refreshJwtService, req)
        : undefined);

    return profileId ? `user:${profileId}` : throttleTracker(req);
  };
}
