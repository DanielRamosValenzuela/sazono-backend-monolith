import type { NextFunction, Request, Response } from 'express';
import { securityHeaders } from './security-headers';

describe('securityHeaders', () => {
  it('sets the hardening headers and continues the chain', () => {
    const setHeader = jest.fn();
    const next = jest.fn() as unknown as NextFunction;

    securityHeaders({} as Request, { setHeader } as unknown as Response, next);

    expect(setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(setHeader).toHaveBeenCalledWith('X-Frame-Options', 'SAMEORIGIN');
    expect(setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
    expect(setHeader).toHaveBeenCalledWith(
      'Strict-Transport-Security',
      expect.stringContaining('max-age='),
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
