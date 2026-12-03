import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

import type { NextFunction, Request, Response } from 'express';

export const FORWARDED_CLIENT_IP_HEADER = 'x-sazono-client-ip';
export const FORWARDED_PROXY_SECRET_HEADER = 'x-sazono-proxy-secret';

type HeaderBag = Record<string, string | string[] | undefined>;

function firstValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;

  return typeof raw === 'string' ? raw.trim() : undefined;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function resolveForwardedClientIp(
  headers: HeaderBag,
  secret: string | undefined,
): string | undefined {
  if (!secret) {
    return undefined;
  }

  const providedSecret = firstValue(headers[FORWARDED_PROXY_SECRET_HEADER]);
  const clientIp = firstValue(headers[FORWARDED_CLIENT_IP_HEADER]);

  if (!providedSecret || !clientIp || clientIp.length > 45) {
    return undefined;
  }

  if (!timingSafeEqual(digest(providedSecret), digest(secret))) {
    return undefined;
  }

  return isIP(clientIp) === 0 ? undefined : clientIp;
}

export function forwardedClientIpMiddleware(secret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const clientIp = resolveForwardedClientIp(req.headers, secret);

    delete req.headers[FORWARDED_PROXY_SECRET_HEADER];

    if (clientIp) {
      Object.defineProperty(req, 'ip', {
        value: clientIp,
        configurable: true,
        enumerable: true,
      });
    }

    next();
  };
}
