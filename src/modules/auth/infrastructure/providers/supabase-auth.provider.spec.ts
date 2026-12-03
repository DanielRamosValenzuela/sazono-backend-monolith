import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { InMemoryCacheStore } from '../../../../common/cache/in-memory-cache.store';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../../common/supabase/supabase.service';
import {
  AUTH_PROVIDER_UNAVAILABLE_CODE,
  SupabaseAuthProvider,
} from './supabase-auth.provider';

describe('SupabaseAuthProvider', () => {
  const queryRawMock = jest.fn();
  const getUserByIdMock = jest.fn();
  const listUsersMock = jest.fn();
  const deleteUserMock = jest.fn();

  const prisma = { $queryRaw: queryRawMock } as unknown as PrismaService;
  const supabaseService = {
    adminClient: {
      auth: {
        admin: {
          getUserById: getUserByIdMock,
          listUsers: listUsersMock,
          deleteUser: deleteUserMock,
        },
      },
    },
  } as unknown as SupabaseService;

  let cache: InMemoryCacheStore;
  let provider: SupabaseAuthProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    cache = new InMemoryCacheStore();
    provider = new SupabaseAuthProvider(supabaseService, prisma, cache);
  });

  describe('getUsersByIds', () => {
    it('loads every missing identity with one query and no Auth admin calls', async () => {
      queryRawMock.mockResolvedValue([
        { id: 'auth-1', email: 'ana@sazonodemo.cl' },
        { id: 'auth-2', email: 'bruno@sazonodemo.cl' },
      ]);

      const result = await provider.getUsersByIds([
        'auth-1',
        'auth-2',
        'auth-1',
      ]);

      expect(queryRawMock).toHaveBeenCalledTimes(1);
      expect(getUserByIdMock).not.toHaveBeenCalled();
      expect(result).toEqual([
        { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
        { authUserId: 'auth-2', email: 'bruno@sazonodemo.cl' },
      ]);
    });

    it('serves repeated lookups from the cache', async () => {
      queryRawMock.mockResolvedValue([
        { id: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);

      await provider.getUsersByIds(['auth-1']);
      const second = await provider.getUsersByIds(['auth-1']);

      expect(queryRawMock).toHaveBeenCalledTimes(1);
      expect(second).toEqual([
        { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);
    });

    it('queries only the identities that are not cached', async () => {
      queryRawMock.mockResolvedValueOnce([
        { id: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);
      await provider.getUsersByIds(['auth-1']);

      queryRawMock.mockResolvedValueOnce([
        { id: 'auth-2', email: 'bruno@sazonodemo.cl' },
      ]);
      const result = await provider.getUsersByIds(['auth-1', 'auth-2']);

      expect(queryRawMock).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(2);
    });

    it('omits identities that do not exist and does not cache them', async () => {
      queryRawMock.mockResolvedValue([]);

      const result = await provider.getUsersByIds(['auth-missing']);
      await provider.getUsersByIds(['auth-missing']);

      expect(result).toEqual([]);
      expect(queryRawMock).toHaveBeenCalledTimes(2);
    });

    it('does not query anything for an empty list', async () => {
      const result = await provider.getUsersByIds([]);

      expect(result).toEqual([]);
      expect(queryRawMock).not.toHaveBeenCalled();
    });

    it('falls back to the Auth admin API when the SQL lookup fails', async () => {
      queryRawMock.mockRejectedValue(new Error('permission denied'));
      getUserByIdMock.mockResolvedValue({
        data: { user: { id: 'auth-1', email: 'ana@sazonodemo.cl' } },
        error: null,
      });

      const result = await provider.getUsersByIds(['auth-1']);

      expect(getUserByIdMock).toHaveBeenCalledWith('auth-1');
      expect(result).toMatchObject([
        { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);
    });

    it('drops a deleted user from the cache', async () => {
      queryRawMock.mockResolvedValue([
        { id: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);
      deleteUserMock.mockResolvedValue({ error: null });
      await provider.getUsersByIds(['auth-1']);

      await provider.deleteUser('auth-1');
      queryRawMock.mockResolvedValue([]);
      const result = await provider.getUsersByIds(['auth-1']);

      expect(result).toEqual([]);
    });
  });

  describe('findUserByEmail', () => {
    it('finds the identity with one indexed query instead of paging every user', async () => {
      queryRawMock.mockResolvedValue([
        { id: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);

      const result = await provider.findUserByEmail('  Ana@SazonoDemo.cl ');

      expect(result).toEqual({
        authUserId: 'auth-1',
        email: 'ana@sazonodemo.cl',
      });
      expect(queryRawMock).toHaveBeenCalledTimes(1);
      expect(queryRawMock.mock.calls[0][1]).toBe('ana@sazonodemo.cl');
      expect(listUsersMock).not.toHaveBeenCalled();
    });

    it('returns null when the email is unknown', async () => {
      queryRawMock.mockResolvedValue([]);

      await expect(
        provider.findUserByEmail('nadie@sazonodemo.cl'),
      ).resolves.toBeNull();
      expect(listUsersMock).not.toHaveBeenCalled();
    });

    it('falls back to scanning the Auth admin users when the SQL lookup fails', async () => {
      queryRawMock.mockRejectedValue(new Error('permission denied'));
      listUsersMock.mockResolvedValue({
        data: {
          users: [{ id: 'auth-1', email: 'Ana@sazonodemo.cl' }],
          aud: 'authenticated',
        },
        error: null,
      });

      const result = await provider.findUserByEmail('ana@sazonodemo.cl');

      expect(result).toEqual({
        authUserId: 'auth-1',
        email: 'Ana@sazonodemo.cl',
      });
    });
  });
});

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
    provider = new SupabaseAuthProvider(
      supabaseService,
      {} as unknown as PrismaService,
      new InMemoryCacheStore(),
    );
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
