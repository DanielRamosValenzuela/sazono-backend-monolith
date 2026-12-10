import { validateEnvironment } from './validate-environment';

const base = {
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

describe('validateEnvironment idle polling variables', () => {
  it('defaults to 10 s for printing, 20 s for card terminals and a 20 s device fallback', () => {
    const config = validateEnvironment(base);

    expect(config.PRINTING_IDLE_INTERVAL_MS).toBe(10000);
    expect(config.CARD_TERMINAL_IDLE_INTERVAL_MS).toBe(20000);
    expect(config.PRINTING_DEVICE_POLL_FALLBACK_MS).toBe(20000);
  });

  it('accepts values inside the limits, including the rollback values', () => {
    const config = validateEnvironment({
      ...base,
      PRINTING_IDLE_INTERVAL_MS: '2000',
      CARD_TERMINAL_IDLE_INTERVAL_MS: '4000',
      PRINTING_DEVICE_POLL_FALLBACK_MS: '10000',
    });

    expect(config.PRINTING_IDLE_INTERVAL_MS).toBe(2000);
    expect(config.CARD_TERMINAL_IDLE_INTERVAL_MS).toBe(4000);
    expect(config.PRINTING_DEVICE_POLL_FALLBACK_MS).toBe(10000);
  });

  it.each([
    ['PRINTING_IDLE_INTERVAL_MS', '999'],
    ['PRINTING_IDLE_INTERVAL_MS', '60001'],
    ['CARD_TERMINAL_IDLE_INTERVAL_MS', '999'],
    ['CARD_TERMINAL_IDLE_INTERVAL_MS', '120001'],
    ['PRINTING_DEVICE_POLL_FALLBACK_MS', '60001'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnvironment({ ...base, [name]: value })).toThrow(name);
  });
});
