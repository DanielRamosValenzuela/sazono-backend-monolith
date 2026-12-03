import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  ListRestaurantsQueryDto,
  PaginatedRestaurantsResponseDto,
  RestaurantSummaryResponseDto,
} from '../presentation/http/dto/list-restaurants.dto';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

@Injectable()
export class ListRestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    query: ListRestaurantsQueryDto = {},
  ): Promise<RestaurantSummaryResponseDto[] | PaginatedRestaurantsResponseDto> {
    const isPaginated =
      query.q !== undefined ||
      query.status !== undefined ||
      query.limit !== undefined ||
      query.offset !== undefined;
    const limit = isPaginated
      ? (query.limit ?? DEFAULT_PAGE_SIZE)
      : MAX_PAGE_SIZE;
    const offset = query.offset ?? 0;
    const where = this.buildWhere(query);

    const [restaurants, total] = await Promise.all([
      this.prisma.restaurant.findMany({
        where,
        include: {
          _count: {
            select: {
              branches: true,
              staffUsers: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
      }),
      isPaginated ? this.prisma.restaurant.count({ where }) : 0,
    ]);

    const items = restaurants.map((restaurant) => ({
      restaurantId: restaurant.id,
      name: restaurant.name,
      legalName: restaurant.legalName,
      slug: restaurant.slug,
      branchQuota: restaurant.branchQuota,
      status: restaurant.status,
      currency: restaurant.currency,
      timezone: restaurant.timezone,
      defaultLanguage: restaurant.defaultLanguage,
      createdAt: restaurant.createdAt.toISOString(),
      branchCount: restaurant._count.branches,
      staffCount: restaurant._count.staffUsers,
    }));

    return isPaginated ? { items, total, limit, offset } : items;
  }

  private buildWhere(
    query: ListRestaurantsQueryDto,
  ): Prisma.RestaurantWhereInput {
    const where: Prisma.RestaurantWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { legalName: { contains: query.q, mode: 'insensitive' } },
        { slug: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    return where;
  }
}
