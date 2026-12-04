import { Inject, Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { cached } from '../../../common/cache/cached';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAttentionPrismaRepository } from '../infrastructure/prisma/branch-attention.prisma.repository';
import {
  ATTENTION_CACHE_TTL_MS,
  ATTENTION_KINDS,
  type AttentionCount,
  type AttentionKind,
} from '../domain/attention';
import type {
  AttentionItemDto,
  BranchAttentionResponseDto,
} from '../presentation/http/dto/analytics.dto';

const attentionCacheKey = (branchId: string) => `branch-attention:${branchId}`;

@Injectable()
export class GetBranchAttentionService {
  constructor(
    private readonly branchAccessService: BranchAccessService,
    private readonly repository: BranchAttentionPrismaRepository,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
  ): Promise<BranchAttentionResponseDto> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      [Role.ADMIN, Role.SUPERVISOR],
    );

    return { items: await this.loadCached(branchId, context.restaurantId) };
  }

  loadCached(
    branchId: string,
    restaurantId: string,
  ): Promise<AttentionItemDto[]> {
    return cached(
      this.cache,
      attentionCacheKey(branchId),
      ATTENTION_CACHE_TTL_MS,
      () => this.load(branchId, restaurantId),
    );
  }

  private async load(
    branchId: string,
    restaurantId: string,
  ): Promise<AttentionItemDto[]> {
    const now = new Date();
    const [tax, printers, terminals, accounts, stale, unavailable] =
      await Promise.all([
        this.repository.taxDocumentsFailed(branchId, now),
        this.repository.printersOffline(branchId),
        this.repository.terminalChargesUnknown(branchId),
        this.repository.paymentAccountErrors(restaurantId, now),
        this.repository.staleTables(branchId, now),
        this.repository.unavailableMenuItems(branchId),
      ]);
    const results: Record<AttentionKind, AttentionCount> = {
      TAX_DOCUMENTS_FAILED: tax,
      PRINTERS_OFFLINE: printers,
      TERMINAL_CHARGES_UNKNOWN: terminals,
      PAYMENT_ACCOUNT_ERROR: accounts,
      STALE_TABLES: stale,
      UNAVAILABLE_MENU_ITEMS: unavailable,
    };

    return ATTENTION_KINDS.filter((kind) => results[kind].count > 0).map(
      (kind) => ({
        kind,
        count: results[kind].count,
        ...(results[kind].samples.length > 0
          ? { samples: results[kind].samples }
          : {}),
      }),
    );
  }
}
