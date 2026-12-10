import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { validateEnvironment } from './validate-environment';

const root = join(__dirname, '..', '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const minimalProduction = {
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

function declaredVariables(): string[] {
  const source = read('src/common/config/validate-environment.ts');
  const body = source.slice(
    source.indexOf('class EnvironmentVariables'),
    source.indexOf('const MERCADOPAGO_REQUIRED_VARIABLE_NAMES'),
  );

  return [...body.matchAll(/^ {2}([A-Z][A-Z0-9_]+)[?!]?\s*[:=]/gm)].map(
    (match) => match[1],
  );
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);

    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }

    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

function readVariables(): string[] {
  const names = new Set<string>();

  for (const file of sourceFiles(join(root, 'src'))) {
    const text = readFileSync(file, 'utf8');

    for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) {
      names.add(match[1]);
    }

    for (const match of text.matchAll(
      /(?:config(?:Service)?|this\.config)\.(?:get|getOrThrow)(?:<[^>]*>)?\(\s*'([A-Z][A-Z0-9_]+)'/g,
    )) {
      names.add(match[1]);
    }
  }

  return [...names];
}

describe('environment coherence', () => {
  const declared = declaredVariables();

  it('declares every variable the code reads', () => {
    expect(declared.length).toBeGreaterThan(100);
    expect(readVariables().filter((name) => !declared.includes(name))).toEqual(
      [],
    );
  });

  it('lists every declared variable in .env.example', () => {
    const example = read('.env.example');
    const listed = [...example.matchAll(/^[A-Z][A-Z0-9_]+(?==)/gm)].map(
      (match) => match[0],
    );

    expect(declared.filter((name) => !listed.includes(name))).toEqual([]);
  });

  it('describes every declared variable in docs/55', () => {
    const doc = read('docs/55-operacion-seguridad-e-infraestructura.md');

    expect(declared.filter((name) => !doc.includes(`\`${name}\``))).toEqual([]);
  });
});

describe('production boot without optional variables', () => {
  it('boots with only the required variables and keeps every feature off', () => {
    const config = validateEnvironment(minimalProduction);

    expect(config.MAIL_API_KEY).toBeUndefined();
    expect(config.MAIL_FROM).toBeUndefined();
    expect(config.UI_PUBLIC_URL).toBeUndefined();
    expect(config.LEAD_NOTIFY_EMAILS).toBeUndefined();
    expect(config.FIREBASE_PROJECT_ID).toBeUndefined();
    expect(config.BRANCH_PULSE_ENABLED).toBe(false);
    expect(config.STAFF_APP_MIN_VERSION_CODE).toBe(0);
    expect(config.STAFF_APP_LATEST_VERSION_NAME).toBeUndefined();
    expect(config.STAFF_APP_DOWNLOAD_URL).toBeUndefined();
    expect(config.MERCADOPAGO_ENABLED).toBe(false);
    expect(config.TRANSBANK_ENABLED).toBe(false);
    expect(config.CARD_TERMINALS_ALLOW_SIMULATED).toBe(false);
    expect(config.SWAGGER_ENABLED).toBe(false);
    expect(config.JWT_ACCESS_TOKEN_EXPIRES_IN).toBe('15m');
  });

  it('boots with every optional variable blank', () => {
    const blank = Object.fromEntries(
      [
        'MAIL_API_KEY',
        'MAIL_FROM',
        'MAIL_REPLY_TO',
        'UI_PUBLIC_URL',
        'LEAD_NOTIFY_EMAILS',
        'FIREBASE_PROJECT_ID',
        'FIREBASE_CLIENT_EMAIL',
        'FIREBASE_PRIVATE_KEY',
        'STAFF_APP_LATEST_VERSION_NAME',
        'STAFF_APP_DOWNLOAD_URL',
        'BRANCH_PULSE_ENABLED',
      ].map((name) => [name, '']),
    );

    expect(() =>
      validateEnvironment({ ...minimalProduction, ...blank }),
    ).not.toThrow();
  });

  it('boots with every round 5 feature configured', () => {
    expect(() =>
      validateEnvironment({
        ...minimalProduction,
        MAIL_API_KEY: 'key-12345678',
        MAIL_FROM: 'Sazono <no-reply@sazono.cl>',
        UI_PUBLIC_URL: 'https://sazono.example.cl',
        LEAD_NOTIFY_EMAILS: 'a@sazono.cl, b@sazono.cl',
        BRANCH_PULSE_ENABLED: 'true',
        STAFF_APP_MIN_VERSION_CODE: '12',
        STAFF_APP_LATEST_VERSION_NAME: '1.2.0',
        STAFF_APP_DOWNLOAD_URL:
          'https://play.google.com/store/apps/details?id=x',
        JWT_ACCESS_TOKEN_EXPIRES_IN: '8h',
      }),
    ).not.toThrow();
  });
});

describe('token duration variables', () => {
  it.each(['15m', '8h', '30d', '3600', '2 days', '900s'])(
    'accepts %s',
    (value) => {
      expect(() =>
        validateEnvironment({
          ...minimalProduction,
          JWT_ACCESS_TOKEN_EXPIRES_IN: value,
          JWT_REFRESH_TOKEN_EXPIRES_IN: value,
        }),
      ).not.toThrow();
    },
  );

  it.each(['abc', '-5m', '1.5h', '15 minutos de más'])(
    'rejects %s',
    (value) => {
      expect(() =>
        validateEnvironment({
          ...minimalProduction,
          JWT_ACCESS_TOKEN_EXPIRES_IN: value,
        }),
      ).toThrow('JWT_ACCESS_TOKEN_EXPIRES_IN');
      expect(() =>
        validateEnvironment({
          ...minimalProduction,
          JWT_REFRESH_TOKEN_EXPIRES_IN: value,
        }),
      ).toThrow('JWT_REFRESH_TOKEN_EXPIRES_IN');
    },
  );

  it('bounds the platform fee and the mail timings', () => {
    expect(() =>
      validateEnvironment({
        ...minimalProduction,
        PAYMENTS_APPLICATION_FEE_BPS: '10001',
      }),
    ).toThrow('PAYMENTS_APPLICATION_FEE_BPS');
    expect(() =>
      validateEnvironment({ ...minimalProduction, MAIL_TIMEOUT_MS: '60001' }),
    ).toThrow('MAIL_TIMEOUT_MS');
    expect(() =>
      validateEnvironment({
        ...minimalProduction,
        MAIL_WORKER_INTERVAL_MS: '3600001',
      }),
    ).toThrow('MAIL_WORKER_INTERVAL_MS');
    expect(() =>
      validateEnvironment({
        ...minimalProduction,
        MAIL_RETRY_BASE_SECONDS: '3601',
      }),
    ).toThrow('MAIL_RETRY_BASE_SECONDS');
  });
});
