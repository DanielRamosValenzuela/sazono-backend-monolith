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

  it('searches among active restaurants only', async () => {
    restaurantFindManyMock.mockResolvedValue([
      { name: 'Sazono Bistro', slug: 'sazono-bistro' },
      { name: 'Belifest', slug: 'belifest' },
    ]);

    const result = await service.execute('  sazono-bistro ');

    expect(restaurantFindManyMock).toHaveBeenCalledWith({
      where: { status: RestaurantStatus.ACTIVE },
      select: { name: true, slug: true },
      orderBy: { name: 'asc' },
      take: 5000,
    });
    expect(result).toEqual([{ name: 'Sazono Bistro', slug: 'sazono-bistro' }]);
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
        'Pollos',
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
