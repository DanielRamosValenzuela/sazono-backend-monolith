import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  buildHttpLoggerOptions,
  resolveHttpLogLevel,
  resolveRequestId,
  resolveSupportSessionProps,
  serializeLoggedRequest,
} from './http-logger-options';

function request(method: string, headers: Record<string, string> = {}) {
  return { method, headers } as unknown as IncomingMessage;
}

function response(statusCode: number) {
  const headers: Record<string, string> = {};

  return {
    statusCode,
    headers,
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  } as unknown as ServerResponse & { headers: Record<string, string> };
}

describe('resolveHttpLogLevel', () => {
  it('logs 5xx and thrown errors as error', () => {
    expect(resolveHttpLogLevel(request('GET'), response(500))).toBe('error');
    expect(
      resolveHttpLogLevel(request('GET'), response(200), new Error()),
    ).toBe('error');
  });

  it('logs 4xx as warn', () => {
    expect(resolveHttpLogLevel(request('GET'), response(404))).toBe('warn');
    expect(resolveHttpLogLevel(request('POST'), response(401))).toBe('warn');
  });

  it('keeps successful reads at debug so polling does not flood the logs', () => {
    expect(resolveHttpLogLevel(request('GET'), response(200))).toBe('debug');
    expect(resolveHttpLogLevel(request('GET'), response(304))).toBe('debug');
  });

  it('logs successful mutations at info', () => {
    expect(resolveHttpLogLevel(request('POST'), response(201))).toBe('info');
    expect(resolveHttpLogLevel(request('PATCH'), response(200))).toBe('info');
    expect(resolveHttpLogLevel(request('DELETE'), response(204))).toBe('info');
  });
});

describe('support session requests', () => {
  const supportRequest = (method: string) =>
    ({
      method,
      headers: {},
      user: { imp: { sessionId: 'session-1', platformAdminId: 'admin-1' } },
    }) as unknown as IncomingMessage;

  it('logs successful reads of a support token at info so every request leaves a line', () => {
    expect(resolveHttpLogLevel(supportRequest('GET'), response(200))).toBe(
      'info',
    );
    expect(resolveHttpLogLevel(supportRequest('GET'), response(304))).toBe(
      'info',
    );
  });

  it('keeps errors and warnings of a support token at their level', () => {
    expect(resolveHttpLogLevel(supportRequest('GET'), response(403))).toBe(
      'warn',
    );
    expect(resolveHttpLogLevel(supportRequest('GET'), response(500))).toBe(
      'error',
    );
  });

  it('adds the session and operator ids only to support requests', () => {
    expect(resolveSupportSessionProps(supportRequest('GET'))).toEqual({
      supportSessionId: 'session-1',
      supportPlatformAdminId: 'admin-1',
    });
    expect(resolveSupportSessionProps(request('GET'))).toEqual({});
    expect(
      resolveSupportSessionProps({
        headers: {},
        user: { profileId: 'staff-1' },
      } as unknown as IncomingMessage),
    ).toEqual({});
  });

  it('wires the props into the logger options', () => {
    expect(buildHttpLoggerOptions('info').customProps).toBe(
      resolveSupportSessionProps,
    );
  });
});

describe('resolveRequestId', () => {
  it('honours a well formed incoming id and echoes it in the response', () => {
    const res = response(200);

    expect(
      resolveRequestId(request('GET', { 'x-request-id': 'abc-123.X_y' }), res),
    ).toBe('abc-123.X_y');
    expect(res.headers['x-request-id']).toBe('abc-123.X_y');
  });

  it('generates an id when the header is missing or malformed', () => {
    const missing = response(200);
    const generated = resolveRequestId(request('GET'), missing);

    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    expect(missing.headers['x-request-id']).toBe(generated);

    const malformed = response(200);
    const replaced = resolveRequestId(
      request('GET', { 'x-request-id': 'bad id\twith spaces' }),
      malformed,
    );

    expect(replaced).toMatch(/^[0-9a-f-]{36}$/);
    expect(malformed.headers['x-request-id']).toBe(replaced);

    const oversized = response(200);

    expect(
      resolveRequestId(
        request('GET', { 'x-request-id': 'a'.repeat(129) }),
        oversized,
      ),
    ).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('serializeLoggedRequest', () => {
  it('drops query strings and headers', () => {
    const serialized = serializeLoggedRequest({
      id: 'r1',
      method: 'GET',
      url: '/api/v1/auth/callback?code=secret&state=abc',
      remoteAddress: '1.2.3.4',
      headers: { authorization: 'Bearer secret' },
    } as never);

    expect(serialized).toEqual({
      id: 'r1',
      method: 'GET',
      url: '/api/v1/auth/callback',
      remoteAddress: '1.2.3.4',
    });
  });

  it.each([
    [
      '/api/v1/qr/tables/Zx9-secretQrToken/menu',
      '/api/v1/qr/tables/[token]/menu',
    ],
    [
      '/api/v1/qr/tables/Zx9-secretQrToken/bill/splits/current/cancel?x=1',
      '/api/v1/qr/tables/[token]/bill/splits/current/cancel',
    ],
    [
      '/api/v1/qr/tables/Zx9-secretQrToken/orders/0b9f/pay/redirect',
      '/api/v1/qr/tables/[token]/orders/0b9f/pay/redirect',
    ],
    [
      '/api/v1/qr/split-participants/part-secret-token/pay',
      '/api/v1/qr/split-participants/[token]/pay',
    ],
    [
      '/api/v1/qr/split-participants/part-secret-token',
      '/api/v1/qr/split-participants/[token]',
    ],
    ['/api/v1/QR/Tables/Zx9-secretQrToken', '/api/v1/QR/Tables/[token]'],
  ])('masks the token segment of %s', (url, expected) => {
    const serialized = serializeLoggedRequest({ method: 'GET', url });

    expect(serialized.url).toBe(expected);
    expect(JSON.stringify(serialized)).not.toMatch(/secret/i);
  });

  it('keeps staff routes that share a segment name readable', () => {
    expect(
      serializeLoggedRequest({ url: '/api/v1/floor/tables/9d1c/qr?x=1' }).url,
    ).toBe('/api/v1/floor/tables/9d1c/qr');
    expect(
      serializeLoggedRequest({ url: '/api/v1/orders/9d1c/items' }).url,
    ).toBe('/api/v1/orders/9d1c/items');
  });

  it('handles a missing url', () => {
    expect(serializeLoggedRequest({}).url).toBe('');
  });
});

describe('buildHttpLoggerOptions', () => {
  it('ignores the root health probe only', () => {
    const options = buildHttpLoggerOptions('info');
    const ignore = (
      options.autoLogging as { ignore: (req: IncomingMessage) => boolean }
    ).ignore;

    expect(options.level).toBe('info');
    expect(ignore({ url: '/' } as IncomingMessage)).toBe(true);
    expect(ignore({ url: '/api/v1/orders' } as IncomingMessage)).toBe(false);
  });
});
