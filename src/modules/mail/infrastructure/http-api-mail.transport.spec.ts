import type { MailConfigService } from '../application/mail-config.service';
import {
  MailSendError,
  type OutgoingEmail,
} from '../application/ports/mail-transport.port';
import { HttpApiMailTransport } from './http-api-mail.transport';

const API_KEY = 're_secret_key_123';

const config = {
  apiKey: API_KEY,
  from: 'Sazono <no-responder@sazono.test>',
  replyTo: 'hola@sazono.test',
  baseUrl: 'https://mail.test',
  timeoutMs: 5000,
} as unknown as MailConfigService;

const email: OutgoingEmail = {
  to: 'persona@example.com',
  subject: 'Asunto',
  html: '<p>cuerpo secreto</p>',
  text: 'cuerpo secreto',
};

const KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

function respond(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return jest.spyOn(global, 'fetch').mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers,
    }),
  );
}

async function failureOf(): Promise<MailSendError> {
  try {
    await new HttpApiMailTransport(config).send(email, KEY);
  } catch (error) {
    return error as MailSendError;
  }

  throw new Error('expected a failure');
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('HttpApiMailTransport success', () => {
  it('posts the message with auth, idempotency key and the provider body', async () => {
    const fetchSpy = respond(200, { id: 'msg-1' });

    await expect(
      new HttpApiMailTransport(config).send(email, KEY),
    ).resolves.toEqual({ providerMessageId: 'msg-1' });

    const [url, init] = fetchSpy.mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;

    expect(url).toBe('https://mail.test/emails');
    expect((init as RequestInit).method).toBe('POST');
    expect(headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(headers['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      from: config.from,
      to: ['persona@example.com'],
      subject: 'Asunto',
      html: email.html,
      text: email.text,
      reply_to: 'hola@sazono.test',
    });
  });

  it('prefers the message reply address and omits it when there is none', async () => {
    const fetchSpy = respond(200, { id: 'msg-2' });

    await new HttpApiMailTransport(config).send(
      { ...email, replyTo: 'lead@example.com' },
      KEY,
    );
    await new HttpApiMailTransport({
      ...config,
      replyTo: undefined,
    } as unknown as MailConfigService).send(email, KEY);

    const first = JSON.parse(
      (fetchSpy.mock.calls[0][1] as RequestInit).body as string,
    );
    const second = JSON.parse(
      (fetchSpy.mock.calls[1][1] as RequestInit).body as string,
    );

    expect(first.reply_to).toBe('lead@example.com');
    expect('reply_to' in second).toBe(false);
  });

  it('tolerates an unreadable success body', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('not json', { status: 200 }));

    await expect(
      new HttpApiMailTransport(config).send(email, KEY),
    ).resolves.toEqual({ providerMessageId: null });
  });
});

describe('HttpApiMailTransport error mapping', () => {
  const cases: Array<{
    label: string;
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
    code: string;
    retryable: boolean;
    retryAfterMs?: number | null;
  }> = [
    {
      label: '401',
      status: 401,
      body: { name: 'missing_api_key' },
      code: 'MAIL_AUTH_FAILED',
      retryable: false,
    },
    {
      label: '403 validation_error',
      status: 403,
      body: { name: 'validation_error' },
      code: 'MAIL_DOMAIN_NOT_VERIFIED',
      retryable: false,
    },
    {
      label: '403 suspended_api_key',
      status: 403,
      body: { name: 'suspended_api_key' },
      code: 'MAIL_AUTH_FAILED',
      retryable: false,
    },
    {
      label: '400',
      status: 400,
      body: { name: 'validation_error' },
      code: 'MAIL_REJECTED',
      retryable: false,
    },
    {
      label: '422',
      status: 422,
      body: { name: 'invalid_parameter' },
      code: 'MAIL_REJECTED',
      retryable: false,
    },
    {
      label: '409 concurrent',
      status: 409,
      body: { name: 'concurrent_idempotent_requests' },
      code: 'MAIL_PROVIDER_BUSY',
      retryable: true,
    },
    {
      label: '409 locked',
      status: 409,
      body: { name: 'resource_locked' },
      code: 'MAIL_PROVIDER_BUSY',
      retryable: true,
    },
    {
      label: '409 invalid',
      status: 409,
      body: { name: 'invalid_idempotent_request' },
      code: 'MAIL_REJECTED',
      retryable: false,
    },
    {
      label: '408',
      status: 408,
      code: 'MAIL_PROVIDER_TIMEOUT',
      retryable: true,
    },
    {
      label: '429 rate with Retry-After',
      status: 429,
      body: { name: 'rate_limit_exceeded' },
      headers: { 'retry-after': '7' },
      code: 'MAIL_RATE_LIMITED',
      retryable: true,
      retryAfterMs: 7000,
    },
    {
      label: '429 rate without header',
      status: 429,
      body: { name: 'rate_limit_exceeded' },
      code: 'MAIL_RATE_LIMITED',
      retryable: true,
      retryAfterMs: null,
    },
    {
      label: '429 rate with huge Retry-After',
      status: 429,
      body: { name: 'rate_limit_exceeded' },
      headers: { 'retry-after': '999999' },
      code: 'MAIL_RATE_LIMITED',
      retryable: true,
      retryAfterMs: 3_600_000,
    },
    {
      label: '429 daily',
      status: 429,
      body: { name: 'daily_quota_exceeded' },
      code: 'MAIL_QUOTA_DAILY',
      retryable: true,
      retryAfterMs: 3_600_000,
    },
    {
      label: '429 monthly',
      status: 429,
      body: { name: 'monthly_quota_exceeded' },
      code: 'MAIL_QUOTA_MONTHLY',
      retryable: false,
    },
    { label: '500', status: 500, code: 'MAIL_PROVIDER_ERROR', retryable: true },
    {
      label: '503',
      status: 503,
      body: { name: 'application_error' },
      code: 'MAIL_PROVIDER_ERROR',
      retryable: true,
    },
    { label: '404', status: 404, code: 'MAIL_REJECTED', retryable: false },
  ];

  it.each(cases)('maps $label', async (item) => {
    respond(item.status, item.body, item.headers);

    const failure = await failureOf();

    expect(failure).toBeInstanceOf(MailSendError);
    expect(failure.code).toBe(item.code);
    expect(failure.retryable).toBe(item.retryable);

    if (item.retryAfterMs !== undefined) {
      expect(failure.retryAfterMs).toBe(item.retryAfterMs);
    }
  });

  it.each([
    new TypeError('fetch failed'),
    Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
    Object.assign(new Error('aborted'), { name: 'AbortError' }),
  ])('maps a network failure (%s) to a retryable error', async (error) => {
    jest.spyOn(global, 'fetch').mockRejectedValue(error);

    const failure = await failureOf();

    expect(failure.code).toBe('MAIL_NETWORK_ERROR');
    expect(failure.retryable).toBe(true);
  });

  it('never leaks the key, the recipient, the content or the provider body', async () => {
    respond(422, {
      name: 'validation_error',
      message: `bad ${email.to} ${API_KEY} ${email.html}`,
    });

    const failure = await failureOf();

    expect(failure.message).toContain('422');
    expect(failure.message).toContain('validation_error');
    expect(failure.message).not.toContain(API_KEY);
    expect(failure.message).not.toContain(email.to);
    expect(failure.message).not.toContain('cuerpo secreto');
    expect(failure.message).not.toContain('bad');
  });
});
