import { Injectable } from '@nestjs/common';
import { RestaurantStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { matchScore } from '../domain/name-match';
import type { RestaurantSearchResultDto } from '../presentation/http/dto/search-restaurants.dto';

const MAX_RESULTS = 5;
const SEARCH_POOL = 5000;

@Injectable()
export class SearchRestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(query: string): Promise<RestaurantSearchResultDto[]> {
    const typed = query.trim();

    if (typed.length < 2) {
      return [];
    }

    const restaurants = await this.prisma.restaurant.findMany({
      where: { status: RestaurantStatus.ACTIVE },
      select: { name: true, slug: true },
      orderBy: { name: 'asc' },
      take: SEARCH_POOL,
    });

    return restaurants
      .flatMap((restaurant) => {
        const score = matchScore(typed, restaurant.name);
        return score === null ? [] : [{ restaurant, score }];
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, MAX_RESULTS)
      .map(({ restaurant }) => restaurant);
  }
}
