import { validateEnvironment } from './validate-environment';

const KEY = 're_super_secret_key';
const mailOn = {
  MAIL_API_KEY: KEY,
  MAIL_FROM: 'Sazono <no-responder@sazono.test>',
  UI_PUBLIC_URL: 'https://app.sazono.test',
};
const production = {
  NODE_ENV: 'production',
  PRINTING_PAIRING_SECRET: 'p'.repeat(32),
  PAYMENTS_ENCRYPTION_KEY: 'EKlKDjUNr1R6j5csePr/2aE14UEF7XAldGQ0sl4IFgw=',
  PROXY_SHARED_SECRET: 'x'.repeat(32),
  JWT_ACCESS_TOKEN_SECRET: 'a'.repeat(40),
  JWT_REFRESH_TOKEN_SECRET: 'r'.repeat(40),
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
};

function messageOf(config: Record<string, unknown>): string {
  try {
    validateEnvironment(config);
  } catch (error) {
    return (error as Error).message;
  }

  return '';
}

describe('validateEnvironment mail variables', () => {
  it('boots with no mail variables and exposes the defaults', () => {
    const config = validateEnvironment({});

    expect(config.MAIL_API_KEY).toBeUndefined();
    expect(config.MAIL_API_BASE_URL).toBe('https://api.resend.com');
    expect(config.MAIL_TIMEOUT_MS).toBe(10000);
    expect(config.MAIL_WORKER_ENABLED).toBe(true);
    expect(config.MAIL_WORKER_INTERVAL_MS).toBe(10000);
    expect(config.MAIL_WORKER_BATCH_SIZE).toBe(10);
    expect(config.MAIL_MAX_ATTEMPTS).toBe(6);
    expect(config.MAIL_RETRY_BASE_SECONDS).toBe(30);
  });

  it('accepts a complete configuration and parses numbers and booleans', () => {
    const config = validateEnvironment({
      ...mailOn,
      MAIL_REPLY_TO: 'hola@sazono.test',
      LEAD_NOTIFY_EMAILS: 'a@sazono.test, b@sazono.test',
      MAIL_API_BASE_URL: 'http://localhost:9099',
      MAIL_WORKER_ENABLED: 'false',
      MAIL_WORKER_INTERVAL_MS: '2000',
      MAIL_WORKER_BATCH_SIZE: '50',
    });

    expect(config.MAIL_WORKER_ENABLED).toBe(false);
    expect(config.MAIL_WORKER_INTERVAL_MS).toBe(2000);
    expect(config.MAIL_WORKER_BATCH_SIZE).toBe(50);
  });

  it('requires the public url when there is a key and leaves the sender to the platform settings', () => {
    expect(messageOf({ MAIL_API_KEY: KEY })).toContain(
      'MAIL_API_KEY requiere la variable: UI_PUBLIC_URL',
    );
    expect(messageOf({ ...mailOn, UI_PUBLIC_URL: undefined })).toContain(
      'MAIL_API_KEY requiere la variable: UI_PUBLIC_URL',
    );
    expect(
      validateEnvironment({ ...mailOn, MAIL_FROM: undefined }).MAIL_FROM,
    ).toBeUndefined();
  });

  it('never echoes the key in an error message', () => {
    for (const config of [
      { MAIL_API_KEY: KEY },
      { ...mailOn, MAIL_FROM: 'roto' },
      { ...mailOn, MAIL_WORKER_BATCH_SIZE: '500' },
      { MAIL_API_KEY: 'short' },
    ]) {
      const message = messageOf(config);

      expect(message).not.toBe('');
      expect(message).not.toContain(KEY);
    }
  });

  it('rejects a key that is too short', () => {
    expect(messageOf({ MAIL_API_KEY: 'short' })).toContain('MAIL_API_KEY');
  });

  it('rejects a malformed sender, reply-to or notification list', () => {
    expect(messageOf({ ...mailOn, MAIL_FROM: 'roto' })).toContain('MAIL_FROM');
    expect(messageOf({ ...mailOn, MAIL_REPLY_TO: 'roto' })).toContain(
      'MAIL_REPLY_TO',
    );
    expect(
      messageOf({ ...mailOn, LEAD_NOTIFY_EMAILS: 'ok@sazono.test, roto' }),
    ).toContain('LEAD_NOTIFY_EMAILS contiene un correo inválido');
    expect(
      messageOf({
        ...mailOn,
        LEAD_NOTIFY_EMAILS: Array.from(
          { length: 6 },
          (_, index) => `u${index}@sazono.test`,
        ).join(','),
      }),
    ).toContain('LEAD_NOTIFY_EMAILS admite como máximo 5 correos');
  });

  it('requires https for the provider and the public url in production', () => {
    expect(() =>
      validateEnvironment({ ...production, ...mailOn }),
    ).not.toThrow();
    expect(
      messageOf({
        ...production,
        ...mailOn,
        MAIL_API_BASE_URL: 'http://localhost:9099',
      }),
    ).toContain('MAIL_API_BASE_URL debe usar https en producción');
    expect(
      messageOf({
        ...production,
        ...mailOn,
        UI_PUBLIC_URL: 'http://app.sazono.test',
      }),
    ).toContain('UI_PUBLIC_URL debe usar https en producción');
  });

  it('ignores blank values', () => {
    const config = validateEnvironment({
      MAIL_API_KEY: '',
      MAIL_FROM: '  ',
      LEAD_NOTIFY_EMAILS: '',
      MAIL_WORKER_INTERVAL_MS: '',
    });

    expect(config.MAIL_API_KEY).toBeUndefined();
    expect(config.MAIL_WORKER_INTERVAL_MS).toBe(10000);
  });

  it('enforces the numeric bounds', () => {
    expect(messageOf({ MAIL_WORKER_INTERVAL_MS: '1999' })).toContain(
      'MAIL_WORKER_INTERVAL_MS',
    );
    expect(messageOf({ MAIL_TIMEOUT_MS: '999' })).toContain('MAIL_TIMEOUT_MS');
    expect(messageOf({ MAIL_WORKER_BATCH_SIZE: '51' })).toContain(
      'MAIL_WORKER_BATCH_SIZE',
    );
    expect(messageOf({ MAIL_MAX_ATTEMPTS: '21' })).toContain(
      'MAIL_MAX_ATTEMPTS',
    );
    expect(messageOf({ MAIL_RETRY_BASE_SECONDS: '0' })).toContain(
      'MAIL_RETRY_BASE_SECONDS',
    );
  });
});
