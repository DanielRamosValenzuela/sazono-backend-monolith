import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { normalizeContactPhone } from '../../../common/validation/phone';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { normalizeRut } from '../../billing/domain/chilean-rut';
import type {
  ListRestaurantsQueryDto,
  PaginatedRestaurantsResponseDto,
  RestaurantSummaryResponseDto,
} from '../presentation/http/dto/list-restaurants.dto';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class ListRestaurantsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
  ) {}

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
    const where = await this.buildWhere(query);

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
      contactPhone: restaurant.contactPhone,
      slug: restaurant.slug,
      branchQuota: restaurant.branchQuota,
      status: restaurant.status,
      country: restaurant.country,
      currency: restaurant.currency,
      timezone: restaurant.timezone,
      defaultLanguage: restaurant.defaultLanguage,
      createdAt: restaurant.createdAt.toISOString(),
      branchCount: restaurant._count.branches,
      staffCount: restaurant._count.staffUsers,
    }));

    return isPaginated ? { items, total, limit, offset } : items;
  }

  private async buildWhere(
    query: ListRestaurantsQueryDto,
  ): Promise<Prisma.RestaurantWhereInput> {
    const where: Prisma.RestaurantWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { legalName: { contains: query.q, mode: 'insensitive' } },
        { slug: { contains: query.q, mode: 'insensitive' } },
        { taxId: { contains: query.q, mode: 'insensitive' } },
        {
          branches: {
            some: { name: { contains: query.q, mode: 'insensitive' } },
          },
        },
      ];

      const rut = normalizeRut(query.q);

      if (rut) {
        where.OR.push({ taxId: rut });
      }

      const contactPhone = normalizeContactPhone(query.q);

      if (contactPhone) {
        where.OR.push({ contactPhone });
      }

      const authUserId = await this.findAuthUserId(query.q);

      if (authUserId) {
        where.OR.push({ staffUsers: { some: { authUserId } } });
      }
    }

    return where;
  }

  private async findAuthUserId(q: string): Promise<string | null> {
    if (!EMAIL_SHAPE.test(q)) {
      return null;
    }

    try {
      return (await this.authProvider.findUserByEmail(q))?.authUserId ?? null;
    } catch {
      return null;
    }
  }
}
