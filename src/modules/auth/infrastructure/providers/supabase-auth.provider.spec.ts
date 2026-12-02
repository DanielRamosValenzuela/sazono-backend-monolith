import { InMemoryCacheStore } from '../../../../common/cache/in-memory-cache.store';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../../common/supabase/supabase.service';
import { SupabaseAuthProvider } from './supabase-auth.provider';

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
      expect(result).toEqual([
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
