import { Inject, Injectable } from '@nestjs/common';
import { TranslationEntityType } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  resolveModifierTranslationTarget,
  type ModifierTranslationEntityType,
} from './modifier-translation-target';
import { invalidateQrMenuCache } from './qr-menu-cache';
import { parseTranslationLocale } from './translation-locale';

@Injectable()
export class DeleteModifierTranslationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  executeForGroup(
    authUser: JwtPayload,
    modifierGroupId: string,
    rawLocale: string,
  ): Promise<void> {
    return this.execute(
      authUser,
      TranslationEntityType.MODIFIER_GROUP,
      modifierGroupId,
      rawLocale,
    );
  }

  executeForOption(
    authUser: JwtPayload,
    modifierOptionId: string,
    rawLocale: string,
  ): Promise<void> {
    return this.execute(
      authUser,
      TranslationEntityType.MODIFIER_OPTION,
      modifierOptionId,
      rawLocale,
    );
  }

  private async execute(
    authUser: JwtPayload,
    entityType: ModifierTranslationEntityType,
    entityId: string,
    rawLocale: string,
  ): Promise<void> {
    const locale = parseTranslationLocale(rawLocale);
    const { branchId } = await resolveModifierTranslationTarget(
      this.prisma,
      this.branchAccessService,
      authUser,
      entityType,
      entityId,
    );

    const { count } = await this.prisma.translation.deleteMany({
      where: { entityId, locale },
    });

    if (count > 0) {
      await invalidateQrMenuCache(this.cache, branchId);
    }
  }
}
