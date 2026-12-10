import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Options } from 'pino-http';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

type SerializedRequest = {
  id?: unknown;
  method?: unknown;
  url?: string;
  remoteAddress?: unknown;
};

export function resolveRequestId(
  req: IncomingMessage,
  res: ServerResponse,
): string {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
      ? incoming
      : randomUUID();

  res.setHeader('x-request-id', requestId);

  return requestId;
}

type SupportAwareRequest = IncomingMessage & {
  user?: { imp?: { sessionId?: unknown; platformAdminId?: unknown } };
};

export function resolveHttpLogLevel(
  req: IncomingMessage,
  res: ServerResponse,
  error?: Error,
): 'error' | 'warn' | 'info' | 'debug' {
  if (error || res.statusCode >= 500) {
    return 'error';
  }

  if (res.statusCode >= 400) {
    return 'warn';
  }

  if ((req as SupportAwareRequest).user?.imp) {
    return 'info';
  }

  return req.method === 'GET' || req.method === 'HEAD' ? 'debug' : 'info';
}

export function resolveSupportSessionProps(
  req: IncomingMessage,
): Record<string, unknown> {
  const imp = (req as SupportAwareRequest).user?.imp;

  return imp
    ? {
        supportSessionId: imp.sessionId,
        supportPlatformAdminId: imp.platformAdminId,
      }
    : {};
}

const PUBLIC_TOKEN_PATH = /(\/qr\/(?:tables|split-participants)\/)[^/]+/gi;

export function maskTokenSegments(path: string): string {
  return path.replace(PUBLIC_TOKEN_PATH, '$1[token]');
}

export function serializeLoggedRequest(req: SerializedRequest) {
  return {
    id: req.id,
    method: req.method,
    url: maskTokenSegments((req.url ?? '').split('?')[0]),
    remoteAddress: req.remoteAddress,
  };
}

export function buildHttpLoggerOptions(level: string): Options {
  return {
    level,
    genReqId: resolveRequestId,
    customLogLevel: resolveHttpLogLevel,
    customProps: resolveSupportSessionProps,
    autoLogging: { ignore: (req) => req.url === '/' },
    serializers: { req: serializeLoggedRequest },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-sazono-proxy-secret"]',
      ],
      remove: true,
    },
  };
}
