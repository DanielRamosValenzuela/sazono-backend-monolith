import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import {
  forwardedClientIpMiddleware,
  resolveForwardedClientIp,
} from './forwarded-client-ip';

const secret = 's'.repeat(40);

function headers(ip?: string | string[], proxySecret?: string | string[]) {
  return {
    'x-sazono-client-ip': ip,
    'x-sazono-proxy-secret': proxySecret,
  };
}

describe('resolveForwardedClientIp', () => {
  it('returns the forwarded ip when the shared secret matches', () => {
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', secret), secret),
    ).toBe('203.0.113.7');
    expect(
      resolveForwardedClientIp(headers('2001:db8::1', secret), secret),
    ).toBe('2001:db8::1');
    expect(
      resolveForwardedClientIp(headers(' 203.0.113.7 ', secret), secret),
    ).toBe('203.0.113.7');
  });

  it('accepts loopback and ipv4-mapped notations', () => {
    expect(resolveForwardedClientIp(headers('::1', secret), secret)).toBe(
      '::1',
    );
    expect(
      resolveForwardedClientIp(headers('::ffff:203.0.113.7', secret), secret),
    ).toBe('::ffff:203.0.113.7');
  });

  it('reads the first value of array headers', () => {
    expect(
      resolveForwardedClientIp(
        headers(['203.0.113.7', '1.1.1.1'], [secret, 'x']),
        secret,
      ),
    ).toBe('203.0.113.7');
  });

  it('ignores the ip when the secret is missing, wrong or of another length', () => {
    expect(
      resolveForwardedClientIp(headers('203.0.113.7'), secret),
    ).toBeUndefined();
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', 'wrong'), secret),
    ).toBeUndefined();
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', secret + 'x'), secret),
    ).toBeUndefined();
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', ''), secret),
    ).toBeUndefined();
  });

  it('is disabled when no secret is configured', () => {
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', 'anything'), undefined),
    ).toBeUndefined();
    expect(
      resolveForwardedClientIp(headers('203.0.113.7', ''), ''),
    ).toBeUndefined();
  });

  it('rejects values that are not an ip address', () => {
    for (const value of [
      'not-an-ip',
      '999.1.1.1',
      '1.2.3.4, 5.6.7.8',
      '',
      '   ',
      'a'.repeat(500),
    ]) {
      expect(
        resolveForwardedClientIp(headers(value, secret), secret),
      ).toBeUndefined();
    }
  });

  it('never throws on empty header bags', () => {
    expect(resolveForwardedClientIp({}, secret)).toBeUndefined();
  });
});

describe('forwardedClientIpMiddleware', () => {
  function run(ip: string | undefined, proxySecret: string | undefined) {
    const req = {
      ip: '10.0.0.1',
      headers: {
        'x-sazono-client-ip': ip,
        'x-sazono-proxy-secret': proxySecret,
      },
    } as unknown as Request;
    const next = jest.fn() as unknown as NextFunction;

    forwardedClientIpMiddleware(secret)(req, {} as Response, next);

    return { req, next };
  }

  it('replaces req.ip with the verified client ip and drops the secret header', () => {
    const { req, next } = run('203.0.113.7', secret);

    expect(req.ip).toBe('203.0.113.7');
    expect(req.headers['x-sazono-proxy-secret']).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('keeps the socket ip when the secret is wrong and still drops the header', () => {
    const { req, next } = run('203.0.113.7', 'nope');

    expect(req.ip).toBe('10.0.0.1');
    expect(req.headers['x-sazono-proxy-secret']).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('keeps the socket ip when no forwarded headers are present', () => {
    const { req } = run(undefined, undefined);

    expect(req.ip).toBe('10.0.0.1');
  });
});

describe('forwardedClientIpMiddleware on a real express app', () => {
  const app = express();

  app.use(forwardedClientIpMiddleware(secret));
  app.get('/ip', (req, res) => {
    res.json({
      ip: req.ip,
      leakedSecret: req.headers['x-sazono-proxy-secret'],
    });
  });

  it('exposes the verified client ip through req.ip', async () => {
    const response = await request(app)
      .get('/ip')
      .set('X-Sazono-Client-Ip', '203.0.113.7')
      .set('X-Sazono-Proxy-Secret', secret);

    expect(response.body).toEqual({ ip: '203.0.113.7' });
  });

  it('keeps the socket address when the secret is wrong', async () => {
    const response = await request(app)
      .get('/ip')
      .set('X-Sazono-Client-Ip', '203.0.113.7')
      .set('X-Sazono-Proxy-Secret', 'wrong');

    expect((response.body as { ip: string }).ip).not.toBe('203.0.113.7');
  });
});
