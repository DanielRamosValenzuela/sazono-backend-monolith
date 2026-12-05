import { Inject, Injectable } from '@nestjs/common';
import { TranslationEntityType } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { UpsertModifierTranslationDto } from '../presentation/http/dto/menus.dto';
import { acquireMenuLock } from './acquire-menu-lock';
import {
  resolveModifierTranslationTarget,
  type ModifierTranslationEntityType,
} from './modifier-translation-target';
import { invalidateQrMenuCache } from './qr-menu-cache';
import { parseTranslationLocale } from './translation-locale';

type ModifierTranslationResult = {
  locale: string;
  name: string;
  description: null;
};

@Injectable()
export class UpsertModifierTranslationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  executeForGroup(
    authUser: JwtPayload,
    modifierGroupId: string,
    rawLocale: string,
    dto: UpsertModifierTranslationDto,
  ): Promise<ModifierTranslationResult> {
    return this.execute(
      authUser,
      TranslationEntityType.MODIFIER_GROUP,
      modifierGroupId,
      rawLocale,
      dto,
    );
  }

  executeForOption(
    authUser: JwtPayload,
    modifierOptionId: string,
    rawLocale: string,
    dto: UpsertModifierTranslationDto,
  ): Promise<ModifierTranslationResult> {
    return this.execute(
      authUser,
      TranslationEntityType.MODIFIER_OPTION,
      modifierOptionId,
      rawLocale,
      dto,
    );
  }

  private async execute(
    authUser: JwtPayload,
    entityType: ModifierTranslationEntityType,
    entityId: string,
    rawLocale: string,
    dto: UpsertModifierTranslationDto,
  ): Promise<ModifierTranslationResult> {
    const locale = parseTranslationLocale(rawLocale);
    const { branchId } = await resolveModifierTranslationTarget(
      this.prisma,
      this.branchAccessService,
      authUser,
      entityType,
      entityId,
    );
    const name = dto.name.trim();

    await this.prisma.$transaction(async (tx) => {
      await acquireMenuLock(
        tx,
        `translation:${entityType}:${entityId}:${locale}`,
      );

      await tx.translation.upsert({
        where: {
          entityType_entityId_locale_fieldName: {
            entityType,
            entityId,
            locale,
            fieldName: 'name',
          },
        },
        create: {
          entityType,
          entityId,
          locale,
          fieldName: 'name',
          translatedValue: name,
        },
        update: { translatedValue: name },
      });
    });

    await invalidateQrMenuCache(this.cache, branchId);

    return { locale, name, description: null };
  }
}
