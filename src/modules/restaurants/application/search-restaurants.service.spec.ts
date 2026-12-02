import { RestaurantStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { SearchRestaurantsService } from './search-restaurants.service';

describe('SearchRestaurantsService', () => {
  const restaurantFindManyMock = jest.fn();
  const prisma = {
    restaurant: {
      findMany: restaurantFindManyMock,
    },
  } as unknown as PrismaService;

  let service: SearchRestaurantsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SearchRestaurantsService(prisma);
  });

  it('searches active restaurants by name fragment', async () => {
    restaurantFindManyMock.mockResolvedValue([
      { name: 'Sazono Bistro', slug: 'sazono-bistro' },
    ]);

    const result = await service.execute('sazono');

    expect(restaurantFindManyMock).toHaveBeenCalledWith({
      where: {
        status: RestaurantStatus.ACTIVE,
        name: {
          contains: 'sazono',
          mode: 'insensitive',
        },
      },
      select: {
        name: true,
        slug: true,
      },
      orderBy: {
        name: 'asc',
      },
      take: 25,
    });
    expect(result).toEqual([{ name: 'Sazono Bistro', slug: 'sazono-bistro' }]);
  });

  it('finds a restaurant from the middle of its name', async () => {
    restaurantFindManyMock.mockResolvedValue([
      { name: 'Belifest', slug: 'belifest' },
    ]);

    const result = await service.execute('  FEST ');

    expect(restaurantFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          name: { contains: 'FEST', mode: 'insensitive' },
        }) as unknown,
      }),
    );
    expect(result).toEqual([{ name: 'Belifest', slug: 'belifest' }]);
  });

  it.each([
    ['%%', '\\%\\%'],
    ['a_b', 'a\\_b'],
    ['a\\b', 'a\\\\b'],
  ])('escapes LIKE wildcards in %s', async (query, escaped) => {
    restaurantFindManyMock.mockResolvedValue([]);

    await service.execute(query);

    expect(restaurantFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          name: { contains: escaped, mode: 'insensitive' },
        }) as unknown,
      }),
    );
  });

  it('keeps prefix ordering based on the literal query when it has wildcards', async () => {
    restaurantFindManyMock.mockResolvedValue([
      { name: 'Casa 100%', slug: 'casa-100' },
      { name: '100% Carne', slug: '100-carne' },
    ]);

    const result = await service.execute('100%');

    expect(result.map((restaurant) => restaurant.name)).toEqual([
      '100% Carne',
      'Casa 100%',
    ]);
  });

  it('lists prefix matches first and returns at most 5', async () => {
    restaurantFindManyMock.mockResolvedValue(
      [
        'Casa Bela',
        'Pizzeria Bella',
        'Bela Vista',
        'La Bela',
        'Belaluz',
        'Bella Notte',
        'Zeta Bel',
      ].map((name) => ({ name, slug: name.toLowerCase() })),
    );

    const result = await service.execute('bel');

    expect(result.map((restaurant) => restaurant.name)).toEqual([
      'Bela Vista',
      'Belaluz',
      'Bella Notte',
      'Casa Bela',
      'Pizzeria Bella',
    ]);
  });

  it('returns an empty array without querying for a query shorter than 2 characters', async () => {
    const result = await service.execute(' a ');

    expect(result).toEqual([]);
    expect(restaurantFindManyMock).not.toHaveBeenCalled();
  });
});
