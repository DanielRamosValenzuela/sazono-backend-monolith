import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetRestaurantBySlugService } from './get-restaurant-by-slug.service';

describe('GetRestaurantBySlugService', () => {
  const findUniqueMock = jest.fn();
  const prisma = {
    restaurant: { findUnique: findUniqueMock },
  } as unknown as PrismaService;

  let service: GetRestaurantBySlugService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetRestaurantBySlugService(prisma);
  });

  it('resolves the slug case-insensitively and returns the canonical one', async () => {
    findUniqueMock.mockResolvedValue({
      name: 'Belifest',
      slug: 'belifest',
      status: 'ACTIVE',
    });

    const result = await service.execute(' BELIFEST ');

    expect(findUniqueMock).toHaveBeenCalledWith({
      where: { slug: 'belifest' },
      select: { name: true, slug: true, status: true },
    });
    expect(result).toEqual({
      name: 'Belifest',
      slug: 'belifest',
      isActive: true,
    });
  });

  it('reports inactive restaurants', async () => {
    findUniqueMock.mockResolvedValue({
      name: 'Belifest',
      slug: 'belifest',
      status: 'INACTIVE',
    });

    expect((await service.execute('belifest')).isActive).toBe(false);
  });

  it('throws not found for unknown slugs', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
