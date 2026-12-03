import { Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { cached, invalidateCached } from '../cache/cached';
import { PrismaService } from '../prisma/prisma.service';

export const BRANCH_FLOOR_SETTINGS_CACHE_TTL_MS = 30_000;

export type BranchFloorSettings = {
  tableAssignmentEnabled: boolean;
  autoDeliverAfterMinutes: number | null;
  partialDeliveryEnabled: boolean;
};

const branchFloorSettingsCacheKey = (branchId: string) =>
  `branch-floor-settings:${branchId}`;

@Injectable()
export class BranchFloorSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  find(branchId: string): Promise<BranchFloorSettings> {
    return cached(
      this.cache,
      branchFloorSettingsCacheKey(branchId),
      BRANCH_FLOOR_SETTINGS_CACHE_TTL_MS,
      async () => {
        const settings = await this.prisma.branchSettings.findUnique({
          where: { branchId },
          select: {
            tableAssignmentEnabled: true,
            autoDeliverAfterMinutes: true,
            partialDeliveryEnabled: true,
          },
        });

        return {
          tableAssignmentEnabled: settings?.tableAssignmentEnabled ?? false,
          autoDeliverAfterMinutes: settings?.autoDeliverAfterMinutes ?? null,
          partialDeliveryEnabled: settings?.partialDeliveryEnabled ?? true,
        };
      },
    );
  }

  invalidate(branchId: string): Promise<void> {
    return invalidateCached(this.cache, branchFloorSettingsCacheKey(branchId));
  }
}
