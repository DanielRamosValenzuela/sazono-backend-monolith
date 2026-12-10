import { validateEnvironment } from './validate-environment';

const KEY = 'EKlKDjUNr1R6j5csePr/2aE14UEF7XAldGQ0sl4IFgw=';
const production = {
  NODE_ENV: 'production',
  PAYMENTS_ENCRYPTION_KEY: KEY,
  PRINTING_PAIRING_SECRET: 'p'.repeat(32),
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

describe('NODE_ENV handling', () => {
  it('treats a missing or blank NODE_ENV as development', () => {
    expect(validateEnvironment({}).NODE_ENV).toBeUndefined();
    expect(validateEnvironment({ NODE_ENV: '  ' }).NODE_ENV).toBeUndefined();
    expect(validateEnvironment({}).SWAGGER_ENABLED).toBe(true);
    expect(validateEnvironment({}).CARD_TERMINALS_ALLOW_SIMULATED).toBe(true);
  });

  it.each(['prod', 'Production', 'staging', 'qa', 'PRODUCTION'])(
    'rejects NODE_ENV=%s instead of falling back to development',
    (value) => {
      expect(() =>
        validateEnvironment({ ...production, NODE_ENV: value }),
      ).toThrow('NODE_ENV');
      expect(() => validateEnvironment({ NODE_ENV: value })).toThrow(
        'NODE_ENV',
      );
    },
  );

  it.each(['development', 'test', 'production'])('accepts %s', (value) => {
    expect(() =>
      validateEnvironment({ ...production, NODE_ENV: value }),
    ).not.toThrow();
  });
});

describe('the current QA without NODE_ENV=production keeps booting', () => {
  const qa = {
    JWT_ACCESS_TOKEN_SECRET: 'qa-access-secret',
    JWT_REFRESH_TOKEN_SECRET: 'qa-refresh-secret',
    SWAGGER_ENABLED: 'true',
    CARD_TERMINALS_ALLOW_SIMULATED: 'true',
    PAYMENTS_QR_GATEWAY_REQUIRED: 'false',
    MERCADOPAGO_POINT_TEST_ACCESS_TOKEN: 'APP_USR-qa-test-token',
    BRANCH_PULSE_ENABLED: 'true',
  };

  it('accepts the permissive flags, no encryption key and no proxy secret', () => {
    const config = validateEnvironment(qa);

    expect(config.SWAGGER_ENABLED).toBe(true);
    expect(config.CARD_TERMINALS_ALLOW_SIMULATED).toBe(true);
    expect(config.PAYMENTS_QR_GATEWAY_REQUIRED).toBe(false);
    expect(config.MERCADOPAGO_POINT_TEST_ACCESS_TOKEN).toBe(
      'APP_USR-qa-test-token',
    );
  });

  it('also accepts them with NODE_ENV=development or test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(() => validateEnvironment({ ...qa, NODE_ENV })).not.toThrow();
    }
  });
});

describe('production strictness', () => {
  it('accepts a complete and hardened production configuration', () => {
    const config = validateEnvironment(production);

    expect(config.SWAGGER_ENABLED).toBe(false);
    expect(config.CARD_TERMINALS_ALLOW_SIMULATED).toBe(false);
    expect(config.PAYMENTS_QR_GATEWAY_REQUIRED).toBe(true);
  });

  it('reports every problem together, in Spanish, without echoing secrets', () => {
    const message = messageOf({
      NODE_ENV: 'production',
      PAYMENTS_QR_GATEWAY_REQUIRED: 'false',
      CARD_TERMINALS_ALLOW_SIMULATED: 'true',
      SWAGGER_ENABLED: 'true',
      MERCADOPAGO_POINT_TEST_ACCESS_TOKEN: 'APP_USR-secret-test-token',
    });

    expect(message).toContain('Configuración insegura para producción');

    for (const name of [
      'JWT_ACCESS_TOKEN_SECRET',
      'JWT_REFRESH_TOKEN_SECRET',
      'SUPABASE_URL',
      'DATABASE_URL',
      'PAYMENTS_ENCRYPTION_KEY',
      'PRINTING_PAIRING_SECRET',
      'PROXY_SHARED_SECRET',
      'PAYMENTS_QR_GATEWAY_REQUIRED no puede ser false',
      'CARD_TERMINALS_ALLOW_SIMULATED no puede ser true',
      'SWAGGER_ENABLED no puede ser true',
      'MERCADOPAGO_POINT_TEST_ACCESS_TOKEN no debe estar definida',
    ]) {
      expect(message).toContain(name);
    }

    expect(message).not.toContain('APP_USR-secret-test-token');
  });

  describe('PAYMENTS_ENCRYPTION_KEY', () => {
    it.each([
      ['missing', undefined],
      ['blank', '   '],
      ['too short', Buffer.alloc(16, 7).toString('base64')],
      ['too long', Buffer.alloc(33, 7).toString('base64')],
      ['not base64', '!!!!'],
    ])('is rejected when %s', (_label, value) => {
      const message = messageOf({
        ...production,
        PAYMENTS_ENCRYPTION_KEY: value,
      });

      expect(message).toContain('PAYMENTS_ENCRYPTION_KEY');
    });

    it('is rejected when its bytes are a repeated placeholder', () => {
      for (const bytes of [Buffer.alloc(32), Buffer.alloc(32, 0xff)]) {
        const value = bytes.toString('base64');
        const message = messageOf({
          ...production,
          PAYMENTS_ENCRYPTION_KEY: value,
        });

        expect(message).toContain('parece un valor de ejemplo');
        expect(message).not.toContain(value);
      }
    });

    it('accepts a real 32 byte key and does not require it outside production', () => {
      expect(() => validateEnvironment(production)).not.toThrow();
      expect(() => validateEnvironment({ NODE_ENV: 'test' })).not.toThrow();
      expect(() =>
        validateEnvironment({
          PAYMENTS_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
        }),
      ).not.toThrow();
    });
  });

  describe('PRINTING_PAIRING_SECRET', () => {
    it('no longer falls back to PAYMENTS_ENCRYPTION_KEY', () => {
      const { PRINTING_PAIRING_SECRET, ...rest } = production;

      expect(PRINTING_PAIRING_SECRET).toBeDefined();
      expect(messageOf(rest)).toContain('PRINTING_PAIRING_SECRET');
    });

    it('must differ from PAYMENTS_ENCRYPTION_KEY', () => {
      expect(
        messageOf({ ...production, PRINTING_PAIRING_SECRET: KEY }),
      ).toContain(
        'PRINTING_PAIRING_SECRET debe ser distinta de PAYMENTS_ENCRYPTION_KEY',
      );
    });

    it('keeps its 32 character minimum', () => {
      expect(() =>
        validateEnvironment({
          ...production,
          PRINTING_PAIRING_SECRET: 'p'.repeat(31),
        }),
      ).toThrow('PRINTING_PAIRING_SECRET');
    });
  });

  describe('PROXY_SHARED_SECRET', () => {
    it('is required in production', () => {
      const { PROXY_SHARED_SECRET, ...rest } = production;

      expect(PROXY_SHARED_SECRET).toBeDefined();
      expect(messageOf(rest)).toContain('PROXY_SHARED_SECRET es obligatoria');
      expect(messageOf({ ...rest, PROXY_SHARED_SECRET: '' })).toContain(
        'PROXY_SHARED_SECRET es obligatoria',
      );
    });

    it('needs at least 32 characters', () => {
      expect(() =>
        validateEnvironment({
          ...production,
          PROXY_SHARED_SECRET: 'x'.repeat(31),
        }),
      ).toThrow('PROXY_SHARED_SECRET');
    });
  });

  describe('PAYMENTS_QR_GATEWAY_REQUIRED', () => {
    it('cannot be false in production', () => {
      expect(
        messageOf({ ...production, PAYMENTS_QR_GATEWAY_REQUIRED: 'false' }),
      ).toContain('PAYMENTS_QR_GATEWAY_REQUIRED no puede ser false');
      expect(
        messageOf({ ...production, PAYMENTS_QR_GATEWAY_REQUIRED: '0' }),
      ).toContain('PAYMENTS_QR_GATEWAY_REQUIRED no puede ser false');
    });

    it('is true by default and accepted as true in production', () => {
      expect(validateEnvironment(production).PAYMENTS_QR_GATEWAY_REQUIRED).toBe(
        true,
      );
      expect(
        validateEnvironment({
          ...production,
          PAYMENTS_QR_GATEWAY_REQUIRED: 'true',
        }).PAYMENTS_QR_GATEWAY_REQUIRED,
      ).toBe(true);
    });
  });

  describe('MERCADOPAGO_POINT_TEST_ACCESS_TOKEN', () => {
    it('stops a production boot when it is defined', () => {
      const message = messageOf({
        ...production,
        MERCADOPAGO_POINT_TEST_ACCESS_TOKEN: 'APP_USR-secret-test-token',
      });

      expect(message).toContain('MERCADOPAGO_POINT_TEST_ACCESS_TOKEN');
      expect(message).not.toContain('APP_USR-secret-test-token');
    });

    it('is fine blank in production and defined outside it', () => {
      expect(() =>
        validateEnvironment({
          ...production,
          MERCADOPAGO_POINT_TEST_ACCESS_TOKEN: '  ',
        }),
      ).not.toThrow();
      expect(() =>
        validateEnvironment({
          NODE_ENV: 'development',
          MERCADOPAGO_POINT_TEST_ACCESS_TOKEN: 'APP_USR-x',
        }),
      ).not.toThrow();
    });
  });

  describe('BRANCH_PULSE_ENABLED', () => {
    it('keeps its logic: off by default in production, on when asked', () => {
      expect(validateEnvironment(production).BRANCH_PULSE_ENABLED).toBe(false);
      expect(
        validateEnvironment({ ...production, BRANCH_PULSE_ENABLED: 'true' })
          .BRANCH_PULSE_ENABLED,
      ).toBe(true);
    });
  });

  it('keeps the Mercado Pago key rule with its own message when the gateway is enabled', () => {
    const mercadoPago = {
      MERCADOPAGO_ENABLED: 'true',
      MERCADOPAGO_CLIENT_ID: 'id',
      MERCADOPAGO_CLIENT_SECRET: 'secret',
      MERCADOPAGO_OAUTH_REDIRECT_URI: 'https://api.test/cb',
      MERCADOPAGO_WEBHOOK_URL: 'https://api.test/wh',
      MERCADOPAGO_WEBHOOK_SECRET: 'whsec',
      PAYMENTS_OAUTH_UI_RETURN_URL: 'https://ui.test/admin/payments',
    };

    expect(() =>
      validateEnvironment({ ...production, ...mercadoPago }),
    ).not.toThrow();
    expect(() =>
      validateEnvironment({
        ...production,
        ...mercadoPago,
        PAYMENTS_ENCRYPTION_KEY: 'c2hvcnQ=',
      }),
    ).toThrow('debe decodificar a 32 bytes');
  });
});
