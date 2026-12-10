import { ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { BootstrapRestaurantService } from './bootstrap-restaurant.service';

describe('BootstrapRestaurantService', () => {
  const createUserMock = jest.fn();
  const deleteUserMock = jest.fn();
  const authProvider = {
    createUser: createUserMock,
    deleteUser: deleteUserMock,
  } as unknown as AuthProvider;

  const transactionMock = jest.fn();
  const restaurantFindManyMock = jest.fn().mockResolvedValue([]);
  const prisma = {
    $transaction: transactionMock,
    restaurant: {
      findMany: restaurantFindManyMock,
    },
  } as unknown as PrismaService;

  const dto = {
    restaurant: {
      name: 'Belifest',
      legalName: 'Belifest SPA',
      defaultLanguage: 'es',
      timezone: 'America/Santiago',
      currency: 'CLP',
    },
    admin: {
      email: 'admin@belifest.cl',
      password: 'Password123!',
      firstName: 'Ada',
      lastName: 'Min',
    },
  };

  let service: BootstrapRestaurantService;

  beforeEach(() => {
    jest.clearAllMocks();
    restaurantFindManyMock.mockResolvedValue([]);
    service = new BootstrapRestaurantService(prisma, authProvider);
  });

  it('creates the restaurant and its first admin', async () => {
    createUserMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: dto.admin.email,
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          restaurant: {
            create: jest.fn().mockResolvedValue({
              id: 'restaurant-1',
              name: dto.restaurant.name,
            }),
          },
          staffUser: {
            create: jest.fn().mockResolvedValue({
              id: 'staff-1',
              firstName: dto.admin.firstName,
              lastName: dto.admin.lastName,
            }),
          },
        }),
    );

    const result = await service.execute(dto);

    expect(result.restaurantId).toBe('restaurant-1');
    expect(result.firstAdmin.authUserId).toBe('auth-1');
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it('maps a duplicate-email AuthError to a 409 ConflictException instead of a raw 500', async () => {
    createUserMock.mockRejectedValue({
      status: 422,
      code: 'email_exists',
      message: 'A user with this email address has already been registered',
    });

    await expect(service.execute(dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(transactionMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it('rejects with the original error for a non-duplicate Supabase failure', async () => {
    const genericError = new Error('network unreachable');
    createUserMock.mockRejectedValue(genericError);

    await expect(service.execute(dto)).rejects.toBe(genericError);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('deletes the just-created auth identity if the Prisma transaction fails', async () => {
    createUserMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: dto.admin.email,
    });
    const dbError = new Error('unique constraint violation');
    transactionMock.mockRejectedValue(dbError);

    await expect(service.execute(dto)).rejects.toBe(dbError);
    expect(deleteUserMock).toHaveBeenCalledWith('auth-1');
  });

  describe('contact phone', () => {
    const createdData = async (
      contactPhone: string | undefined,
    ): Promise<Record<string, unknown>> => {
      let data: Record<string, unknown> = {};
      createUserMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: dto.admin.email,
      });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            restaurant: {
              create: jest
                .fn()
                .mockImplementation(
                  ({ data: input }: { data: Record<string, unknown> }) => {
                    data = input;
                    return Promise.resolve({ id: 'restaurant-1', ...input });
                  },
                ),
            },
            staffUser: {
              create: jest.fn().mockResolvedValue({
                id: 'staff-1',
                firstName: dto.admin.firstName,
                lastName: dto.admin.lastName,
              }),
            },
          }),
      );

      await service.execute({
        ...dto,
        restaurant: { ...dto.restaurant, contactPhone },
      });

      return data;
    };

    it('stores the canonical phone', async () => {
      expect((await createdData('+56 9 1234 5678')).contactPhone).toBe(
        '+56912345678',
      );
    });

    it.each([undefined, '', '   '])('stores null for %j', async (value) => {
      expect((await createdData(value)).contactPhone).toBeNull();
    });
  });

  describe('slug generation and races', () => {
    const arrangeCreate = (slugCapture: { slug?: string }) => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: dto.admin.email,
      });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            restaurant: {
              create: jest
                .fn()
                .mockImplementation(
                  ({ data }: { data: { slug: string; name: string } }) => {
                    slugCapture.slug = data.slug;
                    return Promise.resolve({ id: 'restaurant-1', ...data });
                  },
                ),
            },
            staffUser: {
              create: jest.fn().mockResolvedValue({
                id: 'staff-1',
                firstName: dto.admin.firstName,
                lastName: dto.admin.lastName,
              }),
            },
          }),
      );
    };

    it('picks the first free suffix with a single slug query', async () => {
      const captured: { slug?: string } = {};
      arrangeCreate(captured);
      restaurantFindManyMock.mockResolvedValue([
        { slug: 'belifest' },
        { slug: 'belifest-2' },
        { slug: 'belifest-3' },
        { slug: 'belifest-cafe' },
      ]);

      await service.execute(dto);

      expect(captured.slug).toBe('belifest-4');
      expect(restaurantFindManyMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the plain slug when it is free', async () => {
      const captured: { slug?: string } = {};
      arrangeCreate(captured);
      restaurantFindManyMock.mockResolvedValue([{ slug: 'belifest-cafe' }]);

      await service.execute(dto);

      expect(captured.slug).toBe('belifest');
    });

    it('answers 409 and removes the identity when the slug loses a unique race', async () => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: dto.admin.email,
      });
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(service.execute(dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteUserMock).toHaveBeenCalledTimes(1);
      expect(deleteUserMock).toHaveBeenCalledWith('auth-1');
    });

    it('does not let a failing rollback hide the original error', async () => {
      createUserMock.mockResolvedValue({
        authUserId: 'auth-1',
        email: dto.admin.email,
      });
      const dbError = new Error('db down');
      transactionMock.mockRejectedValue(dbError);
      deleteUserMock.mockRejectedValue(new Error('supabase down'));
      const logSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.execute(dto)).rejects.toBe(dbError);
      expect(logSpy).toHaveBeenCalledTimes(1);
      logSpy.mockRestore();
    });
  });
});
