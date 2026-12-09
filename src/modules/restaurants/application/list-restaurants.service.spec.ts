import { RestaurantStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { ListRestaurantsService } from './list-restaurants.service';

describe('ListRestaurantsService', () => {
  const findManyMock = jest.fn();
  const countMock = jest.fn();
  const prisma = {
    restaurant: { findMany: findManyMock, count: countMock },
  } as unknown as PrismaService;
  const findUserByEmailMock = jest.fn();
  const authProvider = {
    findUserByEmail: findUserByEmailMock,
  } as unknown as AuthProvider;

  const restaurantRow = {
    id: 'restaurant-1',
    name: 'Belifest',
    legalName: null,
    slug: 'belifest',
    branchQuota: 1,
    status: RestaurantStatus.ACTIVE,
    currency: 'CLP',
    timezone: 'America/Santiago',
    defaultLanguage: 'es',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    _count: { branches: 2, staffUsers: 7 },
  };

  let service: ListRestaurantsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListRestaurantsService(prisma, authProvider);
    findManyMock.mockResolvedValue([restaurantRow]);
    countMock.mockResolvedValue(1);
    findUserByEmailMock.mockResolvedValue(null);
  });

  it('without parameters returns a bounded array, newest first', async () => {
    const result = await service.execute();

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {},
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 200,
        skip: 0,
      }),
    );
    expect(countMock).not.toHaveBeenCalled();
    expect(result).toEqual([
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        branchCount: 2,
        staffCount: 7,
      }),
    ]);
  });

  it('with a filter returns a page with the total', async () => {
    countMock.mockResolvedValue(61);

    const result = await service.execute({ status: RestaurantStatus.INACTIVE });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: RestaurantStatus.INACTIVE },
        take: 50,
        skip: 0,
      }),
    );
    expect(result).toEqual({
      items: [expect.objectContaining({ restaurantId: 'restaurant-1' })],
      total: 61,
      limit: 50,
      offset: 0,
    });
  });

  it('searches name, legal name, slug, tax id and branch name and honors limit and offset', async () => {
    await service.execute({ q: 'beli', limit: 10, offset: 30 });

    const where = {
      OR: [
        { name: { contains: 'beli', mode: 'insensitive' } },
        { legalName: { contains: 'beli', mode: 'insensitive' } },
        { slug: { contains: 'beli', mode: 'insensitive' } },
        { taxId: { contains: 'beli', mode: 'insensitive' } },
        {
          branches: {
            some: { name: { contains: 'beli', mode: 'insensitive' } },
          },
        },
      ],
    };

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where, take: 10, skip: 30 }),
    );
    expect(countMock).toHaveBeenCalledWith({ where });
    expect(findUserByEmailMock).not.toHaveBeenCalled();
  });

  it('matches the stored tax id exactly when the query is a valid RUT in any format', async () => {
    await service.execute({ q: '76086428-5' });

    const where = findManyMock.mock.calls[0][0].where;

    expect(where.OR).toContainEqual({ taxId: '76.086.428-5' });
    expect(where.OR).toContainEqual({
      taxId: { contains: '76086428-5', mode: 'insensitive' },
    });
    expect(findUserByEmailMock).not.toHaveBeenCalled();
  });

  it('does not add an exact tax id match when the query is not a valid RUT', async () => {
    await service.execute({ q: '76086428-4' });

    const where = findManyMock.mock.calls[0][0].where;

    expect(where.OR).not.toContainEqual({ taxId: '76.086.428-4' });
    expect(
      where.OR.filter((clause: { taxId?: unknown }) => 'taxId' in clause),
    ).toHaveLength(1);
  });

  it('resolves a full email to the staff identity and matches its restaurants', async () => {
    findUserByEmailMock.mockResolvedValue({
      authUserId: 'auth-1',
      email: 'pedro@miresto.cl',
    });

    await service.execute({ q: 'Pedro@MiResto.cl' });

    const where = findManyMock.mock.calls[0][0].where;

    expect(findUserByEmailMock).toHaveBeenCalledTimes(1);
    expect(findUserByEmailMock).toHaveBeenCalledWith('Pedro@MiResto.cl');
    expect(where.OR).toContainEqual({
      staffUsers: { some: { authUserId: 'auth-1' } },
    });
    expect(countMock).toHaveBeenCalledWith({ where });
  });

  it('adds nothing for an email that has no identity', async () => {
    await service.execute({ q: 'nadie@miresto.cl' });

    const where = findManyMock.mock.calls[0][0].where;

    expect(findUserByEmailMock).toHaveBeenCalledWith('nadie@miresto.cl');
    expect(
      where.OR.filter(
        (clause: { staffUsers?: unknown }) => 'staffUsers' in clause,
      ),
    ).toHaveLength(0);
  });

  it.each([
    'pedro@',
    '@miresto.cl',
    'pedro@miresto',
    'ped ro@miresto.cl',
    'pedro',
  ])('never looks up a partial email (%s)', async (q) => {
    await service.execute({ q });

    expect(findUserByEmailMock).not.toHaveBeenCalled();
  });

  it('keeps the name search working when the identity lookup fails', async () => {
    findUserByEmailMock.mockRejectedValue(new Error('auth unavailable'));

    const result = await service.execute({ q: 'pedro@miresto.cl' });

    const where = findManyMock.mock.calls[0][0].where;

    expect(result).toEqual(expect.objectContaining({ total: 1 }));
    expect(
      where.OR.filter(
        (clause: { staffUsers?: unknown }) => 'staffUsers' in clause,
      ),
    ).toHaveLength(0);
  });
});
