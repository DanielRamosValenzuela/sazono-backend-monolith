import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  RESTAURANT_ACTIVITY_DEFAULT_LIMIT,
  type RestaurantActivityChangeDto,
  type RestaurantActivityResponseDto,
} from '../presentation/http/dto/restaurant-insights.dto';
import { restaurantNotFoundError } from './restaurant-not-found.error';
import { AUDITED_FIELDS } from './update-restaurant.service';

type Scalar = string | number | null;

const auditedFields: readonly string[] = [
  ...AUDITED_FIELDS,
  'platformFee',
  'platformFeeFrom',
  'platformFeeReason',
];

const asRecord = (value: Prisma.JsonValue | null): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

const asScalar = (value: unknown): Scalar | undefined =>
  value === null || typeof value === 'string' || typeof value === 'number'
    ? value
    : undefined;

function changesOf(
  before: Prisma.JsonValue | null,
  after: Prisma.JsonValue | null,
): RestaurantActivityChangeDto[] {
  const previous = asRecord(before);

  return Object.entries(asRecord(after)).flatMap(([field, value]) => {
    const next = asScalar(value);

    return auditedFields.includes(field) && next !== undefined
      ? [{ field, before: asScalar(previous[field]) ?? null, after: next }]
      : [];
  });
}

@Injectable()
export class ListRestaurantActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    restaurantId: string,
    query: { limit?: number },
  ): Promise<RestaurantActivityResponseDto> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { id: true },
    });

    if (!restaurant) {
      throw restaurantNotFoundError();
    }

    const rows = await this.prisma.auditLog.findMany({
      where: {
        restaurantId,
        entityType: 'Restaurant',
        action: 'RESTAURANT_UPDATED',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? RESTAURANT_ACTIVITY_DEFAULT_LIMIT,
      select: {
        id: true,
        createdAt: true,
        actorPlatformAdminId: true,
        before: true,
        after: true,
      },
    });
    const adminIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.actorPlatformAdminId ? [row.actorPlatformAdminId] : [],
        ),
      ),
    ];
    const admins =
      adminIds.length > 0
        ? await this.prisma.platformAdmin.findMany({
            where: { id: { in: adminIds } },
            select: { id: true, firstName: true },
          })
        : [];
    const firstNames = new Map(
      admins.map((admin) => [admin.id, admin.firstName]),
    );

    return {
      items: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        operatorFirstName: row.actorPlatformAdminId
          ? (firstNames.get(row.actorPlatformAdminId) ?? null)
          : null,
        changes: changesOf(row.before, row.after),
      })),
    };
  }
}
