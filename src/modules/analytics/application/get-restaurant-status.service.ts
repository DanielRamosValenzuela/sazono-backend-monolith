import { Injectable, Logger } from '@nestjs/common';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import { GetBranchAttentionService } from './get-branch-attention.service';
import {
  CONSOLIDATED_STATUS_CONCURRENCY,
  mapLimit,
  splitAttention,
  type RestaurantStatusResponse,
} from './restaurant-analytics';
import { RestaurantBranchScopeService } from './restaurant-branch-scope.service';

const SLOW_MS = 6000;

@Injectable()
export class GetRestaurantStatusService {
  private readonly logger = new Logger(GetRestaurantStatusService.name);

  constructor(
    private readonly scopeService: RestaurantBranchScopeService,
    private readonly repository: BranchAnalyticsPrismaRepository,
    private readonly attentionService: GetBranchAttentionService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: { branchIds?: string[] },
  ): Promise<RestaurantStatusResponse> {
    const startedAt = Date.now();
    const scope = await this.scopeService.resolve(authUser, query.branchIds);
    const ids = scope.branches.map((branch) => branch.id);
    const [tableCounts, sessions, attention] = await Promise.all([
      this.repository.tableCountsByBranch(ids),
      this.repository.openSessionsByBranch(ids),
      mapLimit(scope.branches, CONSOLIDATED_STATUS_CONCURRENCY, (branch) =>
        this.attentionService.loadCached(branch.id, scope.restaurantId),
      ),
    ]);
    let paymentAccountErrors = 0;
    const branches = scope.branches.map((branch, index) => {
      const split = splitAttention(attention[index]);

      paymentAccountErrors = Math.max(
        paymentAccountErrors,
        split.paymentAccountErrors,
      );

      return {
        branchId: branch.id,
        name: branch.name,
        openSessions: sessions.get(branch.id) ?? 0,
        occupiedTables: tableCounts.get(branch.id)?.occupied ?? 0,
        totalTables: tableCounts.get(branch.id)?.total ?? 0,
        attention: {
          total: split.items.reduce((sum, item) => sum + item.count, 0),
          items: split.items,
        },
      };
    });
    const sum = (pick: (row: (typeof branches)[number]) => number) =>
      branches.reduce((total, row) => total + pick(row), 0);
    const elapsed = Date.now() - startedAt;
    const line = `consolidated.status restaurant=${scope.restaurantId} branches=${branches.length} ms=${elapsed}`;

    if (elapsed > SLOW_MS) {
      this.logger.warn(line);
    } else {
      this.logger.debug(line);
    }

    return {
      generatedAt: new Date().toISOString(),
      coversAllBranches: scope.coversAllBranches,
      paymentAccountErrors,
      branches,
      totals: {
        openSessions: sum((row) => row.openSessions),
        occupiedTables: sum((row) => row.occupiedTables),
        totalTables: sum((row) => row.totalTables),
        attentionTotal:
          sum((row) => row.attention.total) + paymentAccountErrors,
      },
    };
  }
}
