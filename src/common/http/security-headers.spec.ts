import type { NextFunction, Request, Response } from 'express';
import { securityHeaders } from './security-headers';

function run(path: string) {
  const setHeader = jest.fn();
  const next = jest.fn() as unknown as NextFunction;

  securityHeaders(
    { path } as Request,
    { setHeader } as unknown as Response,
    next,
  );

  return { setHeader, next };
}

describe('securityHeaders', () => {
  it('sets the hardening headers and continues the chain', () => {
    const { setHeader, next } = run('/api/v1/health');

    expect(setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(setHeader).toHaveBeenCalledWith('X-Frame-Options', 'DENY');
    expect(setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
    expect(setHeader).toHaveBeenCalledWith(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains',
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('adds a restrictive CSP to API responses', () => {
    const { setHeader } = run('/api/v1/health');

    expect(setHeader).toHaveBeenCalledWith(
      'Content-Security-Policy',
      expect.stringContaining("default-src 'none'"),
    );
  });

  it('leaves Swagger without the CSP so its page keeps working', () => {
    for (const path of ['/docs', '/docs/', '/docs/swagger-ui.css']) {
      const { setHeader } = run(path);

      expect(setHeader).not.toHaveBeenCalledWith(
        'Content-Security-Policy',
        expect.anything(),
      );
    }
  });
});
