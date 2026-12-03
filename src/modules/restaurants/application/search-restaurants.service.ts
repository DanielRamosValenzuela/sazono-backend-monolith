import { Injectable } from '@nestjs/common';
import { RestaurantStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { RestaurantSearchResultDto } from '../presentation/http/dto/search-restaurants.dto';

const MAX_RESULTS = 5;
const CANDIDATE_POOL = 25;
const LIKE_METACHARACTERS = /[\\%_]/g;

@Injectable()
export class SearchRestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(query: string): Promise<RestaurantSearchResultDto[]> {
    const normalizedQuery = query.trim();

    if (normalizedQuery.length < 2) {
      return [];
    }

    const restaurants = await this.prisma.restaurant.findMany({
      where: {
        status: RestaurantStatus.ACTIVE,
        name: {
          contains: normalizedQuery.replace(LIKE_METACHARACTERS, '\\$&'),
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
      take: CANDIDATE_POOL,
    });

    const lowered = normalizedQuery.toLowerCase();
    const startsWithQuery = (name: string): boolean =>
      name.toLowerCase().startsWith(lowered);

    return [
      ...restaurants.filter(({ name }) => startsWithQuery(name)),
      ...restaurants.filter(({ name }) => !startsWithQuery(name)),
    ].slice(0, MAX_RESULTS);
  }
}
