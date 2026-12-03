import { Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { PrismaService } from '../prisma/prisma.service';

export const BRANCH_TIMEZONE_CACHE_TTL_MS = 5 * 60 * 1000;

const branchTimezoneCacheKey = (branchId: string) =>
  `branch-timezone:${branchId}`;

@Injectable()
export class BranchTimezoneService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async find(branchId: string): Promise<string | null> {
    const key = branchTimezoneCacheKey(branchId);
    const cached = await this.cache.get<string>(key);

    if (cached !== undefined) {
      return cached;
    }

    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { restaurant: { select: { timezone: true } } },
    });

    if (!branch) {
      return null;
    }

    await this.cache.set(
      key,
      branch.restaurant.timezone,
      BRANCH_TIMEZONE_CACHE_TTL_MS,
    );

    return branch.restaurant.timezone;
  }

  async invalidateRestaurant(restaurantId: string): Promise<void> {
    const branches = await this.prisma.branch.findMany({
      where: { restaurantId },
      select: { id: true },
    });

    await Promise.all(
      branches.map((branch) =>
        this.cache.delete(branchTimezoneCacheKey(branch.id)),
      ),
    );
  }
}
