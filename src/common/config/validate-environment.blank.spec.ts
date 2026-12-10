import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateEnvironment } from './validate-environment';

const validProduction = {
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

function parseEnvFile(path: string): Record<string, string> {
  const entries: Record<string, string> = {};

  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();

    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }

    const separator = trimmed.indexOf('=');

    entries[trimmed.slice(0, separator)] = trimmed.slice(separator + 1);
  }

  return entries;
}

describe('validateEnvironment blank optional values', () => {
  it.each(['PROXY_SHARED_SECRET', 'PRINTING_PAIRING_SECRET'] as const)(
    '%s: undefined, empty and whitespace mean unset; 31 characters fail; 32 pass',
    (name) => {
      expect(validateEnvironment({})[name]).toBeUndefined();
      expect(validateEnvironment({ [name]: undefined })[name]).toBeUndefined();
      expect(validateEnvironment({ [name]: '' })[name]).toBeUndefined();
      expect(validateEnvironment({ [name]: '   ' })[name]).toBeUndefined();
      expect(validateEnvironment({ [name]: '\t\n' })[name]).toBeUndefined();
      expect(() => validateEnvironment({ [name]: 'x'.repeat(31) })).toThrow(
        name,
      );
      expect(validateEnvironment({ [name]: 'x'.repeat(32) })[name]).toBe(
        'x'.repeat(32),
      );
    },
  );

  it('does not treat a non-blank value padded with spaces as blank', () => {
    expect(() =>
      validateEnvironment({ PROXY_SHARED_SECRET: ` ${'x'.repeat(10)} ` }),
    ).toThrow('PROXY_SHARED_SECRET');
  });

  it('treats blank enum and url variables as unset and keeps their defaults', () => {
    const config = validateEnvironment({
      MERCADOPAGO_ENVIRONMENT: '',
      TRANSBANK_ENVIRONMENT: ' ',
      LOG_LEVEL: '',
      NODE_ENV: '',
      MERCADOPAGO_API_MODE: '',
      OPENFACTURA_SANDBOX_BASE_URL: '',
      OPENFACTURA_PRODUCTION_BASE_URL: '  ',
    });

    expect(config.MERCADOPAGO_ENVIRONMENT).toBeUndefined();
    expect(config.TRANSBANK_ENVIRONMENT).toBeUndefined();
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.NODE_ENV).toBeUndefined();
    expect(config.MERCADOPAGO_API_MODE).toBe('payments');
    expect(config.OPENFACTURA_SANDBOX_BASE_URL).toBe(
      'https://dev-api.haulmer.com',
    );
    expect(config.OPENFACTURA_PRODUCTION_BASE_URL).toBe(
      'https://api.haulmer.com',
    );
  });

  it('keeps validating non-blank values', () => {
    expect(() =>
      validateEnvironment({ MERCADOPAGO_ENVIRONMENT: 'staging' }),
    ).toThrow();
    expect(() =>
      validateEnvironment({ OPENFACTURA_SANDBOX_BASE_URL: 'not-a-url' }),
    ).toThrow();
    expect(() => validateEnvironment({ LOG_LEVEL: 'verbose' })).toThrow();
  });

  it('removes the blank value from process.env so readers see it as unset', () => {
    process.env.PRINTING_PAIRING_SECRET = '   ';
    process.env.TRANSBANK_ENVIRONMENT = '';
    process.env.UNRELATED_BLANK_VARIABLE = '';

    try {
      validateEnvironment({
        PRINTING_PAIRING_SECRET: '   ',
        TRANSBANK_ENVIRONMENT: '',
        UNRELATED_BLANK_VARIABLE: '',
      });

      expect(process.env.PRINTING_PAIRING_SECRET).toBeUndefined();
      expect(process.env.TRANSBANK_ENVIRONMENT).toBeUndefined();
      expect(process.env.UNRELATED_BLANK_VARIABLE).toBe('');
    } finally {
      delete process.env.UNRELATED_BLANK_VARIABLE;
    }
  });

  it('still enforces the production safety checks on blank values', () => {
    expect(() =>
      validateEnvironment({ ...validProduction, PRINTING_PAIRING_SECRET: '' }),
    ).toThrow('PRINTING_PAIRING_SECRET');
    expect(() =>
      validateEnvironment({
        ...validProduction,
        PRINTING_PAIRING_SECRET: '   ',
      }),
    ).toThrow('PRINTING_PAIRING_SECRET');
    expect(() =>
      validateEnvironment({ ...validProduction, JWT_ACCESS_TOKEN_SECRET: '' }),
    ).toThrow('JWT_ACCESS_TOKEN_SECRET');
    expect(() =>
      validateEnvironment({ ...validProduction, DATABASE_URL: ' ' }),
    ).toThrow('DATABASE_URL');
    expect(() =>
      validateEnvironment({
        ...validProduction,
        PRINTING_PAIRING_SECRET: '',
        PAYMENTS_ENCRYPTION_KEY: validProduction.PAYMENTS_ENCRYPTION_KEY,
      }),
    ).toThrow('PRINTING_PAIRING_SECRET');
    expect(() =>
      validateEnvironment({ ...validProduction, PAYMENTS_ENCRYPTION_KEY: ' ' }),
    ).toThrow('PAYMENTS_ENCRYPTION_KEY');
    expect(() =>
      validateEnvironment({ ...validProduction, PROXY_SHARED_SECRET: ' ' }),
    ).toThrow('PROXY_SHARED_SECRET');
  });

  it('keeps the required variables of an enabled gateway even when they are blank', () => {
    expect(() =>
      validateEnvironment({
        MERCADOPAGO_ENABLED: 'true',
        MERCADOPAGO_CLIENT_ID: '',
        MERCADOPAGO_CLIENT_SECRET: '   ',
      }),
    ).toThrow('MERCADOPAGO_CLIENT_ID');
    expect(() =>
      validateEnvironment({ TRANSBANK_ENABLED: 'true', TRANSBANK_API_KEY: '' }),
    ).toThrow('TRANSBANK_API_KEY');
  });

  it('applies the environment based flag defaults when they are blank', () => {
    expect(
      validateEnvironment({ ...validProduction, SWAGGER_ENABLED: '' })
        .SWAGGER_ENABLED,
    ).toBe(false);
    expect(
      validateEnvironment({ CARD_TERMINALS_ALLOW_SIMULATED: ' ' })
        .CARD_TERMINALS_ALLOW_SIMULATED,
    ).toBe(true);
  });

  it('defaults the live branch channel by environment and respects explicit values', () => {
    expect(validateEnvironment({}).BRANCH_PULSE_ENABLED).toBe(true);
    expect(
      validateEnvironment({
        NODE_ENV: 'development',
        BRANCH_PULSE_ENABLED: ' ',
      }).BRANCH_PULSE_ENABLED,
    ).toBe(true);
    expect(
      validateEnvironment({ NODE_ENV: 'test', BRANCH_PULSE_ENABLED: '' })
        .BRANCH_PULSE_ENABLED,
    ).toBe(true);
    expect(
      validateEnvironment({ ...validProduction }).BRANCH_PULSE_ENABLED,
    ).toBe(false);
    expect(
      validateEnvironment({ ...validProduction, BRANCH_PULSE_ENABLED: '' })
        .BRANCH_PULSE_ENABLED,
    ).toBe(false);
    expect(
      validateEnvironment({ ...validProduction, BRANCH_PULSE_ENABLED: 'true' })
        .BRANCH_PULSE_ENABLED,
    ).toBe(true);
    expect(
      validateEnvironment({
        NODE_ENV: 'development',
        BRANCH_PULSE_ENABLED: 'false',
      }).BRANCH_PULSE_ENABLED,
    ).toBe(false);
  });
});

describe('validateEnvironment with the shipped .env.example', () => {
  const example = parseEnvFile(
    join(__dirname, '..', '..', '..', '.env.example'),
  );

  it('ships blank optional secrets that must not break the boot', () => {
    expect(example.PROXY_SHARED_SECRET).toBe('');
    expect(example.PRINTING_PAIRING_SECRET).toBe('');
  });

  it('boots with exactly the variables of .env.example', () => {
    expect(() => validateEnvironment(example)).not.toThrow();
  });

  it('boots with .env.example when every value is padded with spaces or blanked', () => {
    const blanked = Object.fromEntries(
      Object.entries(example).map(([name, value]) => [
        name,
        value === '' ? '   ' : value,
      ]),
    );

    expect(() => validateEnvironment(blanked)).not.toThrow();
  });
});
