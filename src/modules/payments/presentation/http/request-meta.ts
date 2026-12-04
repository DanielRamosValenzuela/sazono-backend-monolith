import type { Request } from 'express';

const MAX_IP_LENGTH = 200;

export type RequestMeta = {
  ip: string | null;
  userAgent: string | null;
};

export function readRequestMeta(request: Request): RequestMeta {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, MAX_IP_LENGTH) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}
