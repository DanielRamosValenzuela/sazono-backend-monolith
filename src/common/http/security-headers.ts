import type { NextFunction, Request, Response } from 'express';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

const API_CONTENT_SECURITY_POLICY =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function isSwaggerPath(path: string | undefined): boolean {
  return path === '/docs' || path?.startsWith('/docs/') === true;
}

export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }

  if (!isSwaggerPath(req.path)) {
    res.setHeader('Content-Security-Policy', API_CONTENT_SECURITY_POLICY);
  }

  next();
}
