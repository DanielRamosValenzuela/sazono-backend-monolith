import { validateEnvironment } from './validate-environment';

const validProduction = {
  NODE_ENV: 'production',
  PRINTING_PAIRING_SECRET: 'p'.repeat(32),
  JWT_ACCESS_TOKEN_SECRET: 'a'.repeat(40),
  JWT_REFRESH_TOKEN_SECRET: 'r'.repeat(40),
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
};

describe('validateEnvironment production safety', () => {
  it('accepts a complete production configuration', () => {
    expect(() => validateEnvironment(validProduction)).not.toThrow();
  });

  it('rejects the default jwt secrets in production without echoing values', () => {
    const { JWT_ACCESS_TOKEN_SECRET, JWT_REFRESH_TOKEN_SECRET, ...rest } =
      validProduction;

    expect(JWT_ACCESS_TOKEN_SECRET).toBeDefined();
    expect(JWT_REFRESH_TOKEN_SECRET).toBeDefined();

    let message = '';

    try {
      validateEnvironment(rest);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('JWT_ACCESS_TOKEN_SECRET');
    expect(message).toContain('JWT_REFRESH_TOKEN_SECRET');
    expect(message).not.toContain('change-me-refresh');
  });

  it('rejects placeholder-prefixed, short and equal secrets in production', () => {
    expect(() =>
      validateEnvironment({
        ...validProduction,
        JWT_ACCESS_TOKEN_SECRET: `change-me-${'x'.repeat(40)}`,
      }),
    ).toThrow('JWT_ACCESS_TOKEN_SECRET');
    expect(() =>
      validateEnvironment({
        ...validProduction,
        JWT_REFRESH_TOKEN_SECRET: 'r'.repeat(31),
      }),
    ).toThrow('JWT_REFRESH_TOKEN_SECRET');
    expect(() =>
      validateEnvironment({
        ...validProduction,
        JWT_REFRESH_TOKEN_SECRET: validProduction.JWT_ACCESS_TOKEN_SECRET,
      }),
    ).toThrow('deben ser distintos');
  });

  it('requires the supabase and database variables in production', () => {
    for (const name of [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATABASE_URL',
    ]) {
      expect(() =>
        validateEnvironment({ ...validProduction, [name]: '' }),
      ).toThrow(name);
    }
  });

  it('keeps the permissive defaults in development and test', () => {
    expect(() => validateEnvironment({})).not.toThrow();
    expect(() =>
      validateEnvironment({ NODE_ENV: 'development' }),
    ).not.toThrow();
    expect(() => validateEnvironment({ NODE_ENV: 'test' })).not.toThrow();
  });
});

describe('validateEnvironment swagger default', () => {
  it('is enabled outside production and disabled in production', () => {
    expect(validateEnvironment({}).SWAGGER_ENABLED).toBe(true);
    expect(
      validateEnvironment({ NODE_ENV: 'development' }).SWAGGER_ENABLED,
    ).toBe(true);
    expect(validateEnvironment(validProduction).SWAGGER_ENABLED).toBe(false);
    expect(
      validateEnvironment({ ...validProduction, SWAGGER_ENABLED: '' })
        .SWAGGER_ENABLED,
    ).toBe(false);
  });

  it('honours an explicit value in every environment', () => {
    expect(
      validateEnvironment({ ...validProduction, SWAGGER_ENABLED: 'true' })
        .SWAGGER_ENABLED,
    ).toBe(true);
    expect(
      validateEnvironment({ NODE_ENV: 'development', SWAGGER_ENABLED: 'false' })
        .SWAGGER_ENABLED,
    ).toBe(false);
  });
});

describe('validateEnvironment proxy shared secret', () => {
  it('is optional and must have at least 32 characters when present', () => {
    expect(validateEnvironment({}).PROXY_SHARED_SECRET).toBeUndefined();
    expect(
      validateEnvironment({ PROXY_SHARED_SECRET: 'x'.repeat(32) })
        .PROXY_SHARED_SECRET,
    ).toBe('x'.repeat(32));
    expect(() =>
      validateEnvironment({ PROXY_SHARED_SECRET: 'x'.repeat(31) }),
    ).toThrow();
  });
});

describe('validateEnvironment simulated card terminals', () => {
  it('is allowed outside production and forbidden in production by default', () => {
    expect(validateEnvironment({}).CARD_TERMINALS_ALLOW_SIMULATED).toBe(true);
    expect(
      validateEnvironment({ NODE_ENV: 'test' }).CARD_TERMINALS_ALLOW_SIMULATED,
    ).toBe(true);
    expect(
      validateEnvironment(validProduction).CARD_TERMINALS_ALLOW_SIMULATED,
    ).toBe(false);
  });

  it('honours an explicit value in every environment', () => {
    expect(
      validateEnvironment({
        ...validProduction,
        CARD_TERMINALS_ALLOW_SIMULATED: 'true',
      }).CARD_TERMINALS_ALLOW_SIMULATED,
    ).toBe(true);
    expect(
      validateEnvironment({ CARD_TERMINALS_ALLOW_SIMULATED: 'false' })
        .CARD_TERMINALS_ALLOW_SIMULATED,
    ).toBe(false);
  });
});

describe('validateEnvironment background job flags', () => {
  const flags = [
    'MERCADOPAGO_RECONCILIATION_ENABLED',
    'TRANSBANK_RECONCILIATION_ENABLED',
    'COUNTER_SESSIONS_SWEEP_ENABLED',
  ] as const;

  it('enables every job by default', () => {
    const config = validateEnvironment({});

    for (const flag of flags) {
      expect(config[flag]).toBe(true);
    }
  });

  it('lets a secondary instance switch each job off', () => {
    for (const flag of flags) {
      expect(validateEnvironment({ [flag]: 'false' })[flag]).toBe(false);
    }
  });
});
