import { RestaurantStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListRestaurantsService } from './list-restaurants.service';

describe('ListRestaurantsService', () => {
  const findManyMock = jest.fn();
  const countMock = jest.fn();
  const prisma = {
    restaurant: { findMany: findManyMock, count: countMock },
  } as unknown as PrismaService;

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
    service = new ListRestaurantsService(prisma);
    findManyMock.mockResolvedValue([restaurantRow]);
    countMock.mockResolvedValue(1);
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

  it('searches name, legal name and slug and honors limit and offset', async () => {
    await service.execute({ q: 'beli', limit: 10, offset: 30 });

    const where = {
      OR: [
        { name: { contains: 'beli', mode: 'insensitive' } },
        { legalName: { contains: 'beli', mode: 'insensitive' } },
        { slug: { contains: 'beli', mode: 'insensitive' } },
      ],
    };

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where, take: 10, skip: 30 }),
    );
    expect(countMock).toHaveBeenCalledWith({ where });
  });
});
