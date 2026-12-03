import { Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_BUSINESS_DAY_START_HOUR } from '../time/restaurant-time';

export const BRANCH_TIMEZONE_CACHE_TTL_MS = 5 * 60 * 1000;

export type BranchClock = {
  timeZone: string;
  businessDayStartHour: number;
};

const branchClockCacheKey = (branchId: string) => `branch-clock:${branchId}`;

@Injectable()
export class BranchTimezoneService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async find(branchId: string): Promise<string | null> {
    return (await this.findClock(branchId))?.timeZone ?? null;
  }

  async findClock(branchId: string): Promise<BranchClock | null> {
    const key = branchClockCacheKey(branchId);
    const cached = await this.cache.get<BranchClock>(key);

    if (cached !== undefined) {
      return cached;
    }

    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        restaurant: { select: { timezone: true } },
        settings: { select: { businessDayStartHour: true } },
      },
    });

    if (!branch) {
      return null;
    }

    const clock: BranchClock = {
      timeZone: branch.restaurant.timezone,
      businessDayStartHour:
        branch.settings?.businessDayStartHour ??
        DEFAULT_BUSINESS_DAY_START_HOUR,
    };

    await this.cache.set(key, clock, BRANCH_TIMEZONE_CACHE_TTL_MS);

    return clock;
  }

  invalidateBranch(branchId: string): Promise<void> {
    return this.cache.delete(branchClockCacheKey(branchId));
  }

  async invalidateRestaurant(restaurantId: string): Promise<void> {
    const branches = await this.prisma.branch.findMany({
      where: { restaurantId },
      select: { id: true },
    });

    await Promise.all(
      branches.map((branch) => this.invalidateBranch(branch.id)),
    );
  }
}
