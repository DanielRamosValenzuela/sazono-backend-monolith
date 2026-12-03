import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { SupabaseService } from '../../../../common/supabase/supabase.service';
import {
  AUTH_PROVIDER_UNAVAILABLE_CODE,
  SupabaseAuthProvider,
} from './supabase-auth.provider';

describe('SupabaseAuthProvider.signInWithPassword', () => {
  const signInMock = jest.fn();
  const supabaseService = {
    publicClient: { auth: { signInWithPassword: signInMock } },
  } as unknown as SupabaseService;

  let provider: SupabaseAuthProvider;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    provider = new SupabaseAuthProvider(supabaseService);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('returns the identity for valid credentials', async () => {
    signInMock.mockResolvedValue({
      data: { user: { id: 'auth-1', email: 'ana@resto.cl' } },
      error: null,
    });

    await expect(
      provider.signInWithPassword('ana@resto.cl', 'Password123!'),
    ).resolves.toEqual({ authUserId: 'auth-1', email: 'ana@resto.cl' });
  });

  it.each([
    { name: 'AuthApiError', status: 400, code: 'invalid_credentials' },
    { name: 'AuthApiError', status: 400, code: 'email_not_confirmed' },
    { name: 'AuthApiError', status: 422, code: 'validation_failed' },
  ])('keeps answering null for a rejected login ($code)', async (error) => {
    signInMock.mockResolvedValue({ data: { user: null }, error });

    await expect(
      provider.signInWithPassword('ana@resto.cl', 'wrong'),
    ).resolves.toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit' },
    { name: 'AuthApiError', status: 503, code: undefined },
    { name: 'AuthApiError', status: 500, code: 'unexpected_failure' },
    { name: 'AuthRetryableFetchError', status: 0, code: undefined },
    { name: 'AuthRetryableFetchError', status: undefined, code: undefined },
  ])(
    'answers 503 with a stable code for $name status $status',
    async (error) => {
      signInMock.mockResolvedValue({ data: { user: null }, error });

      const failure = await provider
        .signInWithPassword('ana@resto.cl', 'Password123!')
        .catch((caught: unknown) => caught);

      expect(failure).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (failure as ServiceUnavailableException).getResponse(),
      ).toMatchObject({ code: AUTH_PROVIDER_UNAVAILABLE_CODE });
    },
  );

  it('never writes the e-mail or the password to the logs', async () => {
    signInMock.mockResolvedValue({
      data: { user: null },
      error: {
        name: 'AuthApiError',
        status: 429,
        code: 'over_request_rate_limit',
      },
    });

    await provider
      .signInWithPassword('ana@resto.cl', 'Password123!')
      .catch(() => undefined);

    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain('ana@resto.cl');
    expect(logged).not.toContain('Password123!');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
