import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  PreparationStationStatus,
  TableStatus,
  TranslationEntityType,
} from '@prisma/client';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { safeTimeZone } from '../../../common/time/restaurant-time';
import {
  isQrBranchAvailable,
  isQrOrderingEnabled,
} from '../../floor/domain/qr-branch-availability';
import {
  evaluateQrOrdering,
  partitionCategoriesBySchedule,
} from '../domain/availability-schedule';
import { keepReachableCategories } from './menu-category-tree';
import {
  groupTranslationsByEntity,
  mapQrMenu,
  type QrMenuContent,
} from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { collectModifierEntityIds } from './modifier-translations';
import { QR_MENU_CACHE_TTL_MS, qrMenuCacheKey } from './qr-menu-cache';
import { normalizeTranslationLocale } from './translation-locale';
import type { QrMenuResponseDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class GetPublishedMenuByQrService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(qrToken: string, locale?: unknown): Promise<QrMenuResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
      select: {
        branchId: true,
        isVirtual: true,
        status: true,
        code: true,
        name: true,
        branch: {
          select: {
            name: true,
            status: true,
            restaurant: {
              select: { name: true, status: true, timezone: true },
            },
            settings: {
              select: {
                qrOrderingEnabled: true,
                openingHours: true,
                defaultMenu: {
                  select: {
                    id: true,
                    status: true,
                    version: true,
                    defaultLanguage: true,
                  },
                },
              },
            },
          },
        },
      },
      relationLoadStrategy: 'join',
    });

    if (
      !table ||
      table.isVirtual ||
      table.status === TableStatus.DISABLED ||
      !isQrBranchAvailable(table.branch)
    ) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const defaultMenu = table.branch.settings?.defaultMenu;

    if (!defaultMenu || defaultMenu.status !== MenuStatus.PUBLISHED) {
      throw new NotFoundException(
        'La sucursal no tiene una carta publicada disponible.',
      );
    }

    const now = new Date();
    const timeZone = safeTimeZone(table.branch.restaurant.timezone);
    const ordering = evaluateQrOrdering({
      manualEnabled: isQrOrderingEnabled(table.branch.settings),
      openingHours: table.branch.settings?.openingHours,
      now,
      timeZone,
    });
    const qrContext = {
      table: { code: table.code, name: table.name },
      restaurantName: table.branch.restaurant.name,
      branchName: table.branch.name,
    };
    const requestedLocale = normalizeTranslationLocale(locale);
    const translationLocale =
      requestedLocale &&
      requestedLocale !==
        normalizeTranslationLocale(defaultMenu.defaultLanguage)
        ? requestedLocale
        : undefined;
    const cacheKey = await qrMenuCacheKey(
      this.cache,
      table.branchId,
      defaultMenu.id,
      defaultMenu.version,
      translationLocale,
    );
    let content = await this.cache.get<QrMenuContent>(cacheKey);

    if (!content) {
      content = await this.buildMenu(defaultMenu.id, translationLocale);
      await this.cache.set(cacheKey, content, QR_MENU_CACHE_TTL_MS);
    }

    return {
      ...content,
      ...this.applySchedule(content, ordering, now, timeZone),
      ...qrContext,
    };
  }

  private applySchedule(
    content: QrMenuContent,
    ordering: ReturnType<typeof evaluateQrOrdering>,
    now: Date,
    timeZone: string,
  ): Pick<
    QrMenuResponseDto,
    | 'categories'
    | 'qrOrderingEnabled'
    | 'orderingClosedReason'
    | 'nextOpenAt'
    | 'timeZone'
    | 'hasSchedule'
    | 'hiddenCategories'
  > {
    const closed = {
      qrOrderingEnabled: ordering.open,
      orderingClosedReason: ordering.closedReason,
      nextOpenAt: ordering.nextOpenAt?.toISOString() ?? null,
      timeZone,
    };
    const hasCategoryWindows = content.categories.some((category) =>
      Boolean(category.availability),
    );
    const hasSchedule = ordering.hasHours || hasCategoryWindows;

    if (!ordering.open || !hasCategoryWindows) {
      return {
        ...closed,
        categories: content.categories,
        hasSchedule,
        hiddenCategories: [],
      };
    }

    const { visibleIds, hidden } = partitionCategoriesBySchedule(
      content.categories.map((category) => ({
        id: category.menuCategoryId,
        parentId: category.parentId,
        name: category.name,
        availability: category.availability,
        hasItems: category.items.length > 0,
      })),
      now,
      timeZone,
    );

    return {
      ...closed,
      categories: content.categories.filter((category) =>
        visibleIds.has(category.menuCategoryId),
      ),
      hasSchedule,
      hiddenCategories: hidden.map((category) => ({
        menuCategoryId: category.id,
        name: category.name,
        nextAvailableAt: category.nextAvailableAt?.toISOString() ?? null,
      })),
    };
  }

  private async buildMenu(
    menuId: string,
    locale: string | undefined,
  ): Promise<QrMenuContent> {
    const storedMenu = await this.prisma.menu.findUniqueOrThrow({
      where: {
        id: menuId,
      },
      include: {
        categories: {
          where: {
            status: MenuCategoryStatus.ACTIVE,
          },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: {
            items: {
              where: {
                isAvailable: true,
                preparationStation: {
                  status: PreparationStationStatus.ACTIVE,
                },
              },
              orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
              include: {
                media: {
                  orderBy: { sortOrder: 'asc' },
                },
                modifierGroups: {
                  orderBy: { sortOrder: 'asc' },
                  include: {
                    modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
                  },
                },
              },
            },
          },
        },
      },
    });

    const menu = {
      ...storedMenu,
      categories: keepReachableCategories(storedMenu.categories),
    };

    if (!locale) {
      return mapQrMenu(menu);
    }

    const categoryIds = menu.categories.map((category) => category.id);
    const itemIds = menu.categories.flatMap((category) =>
      category.items.map((item) => item.id),
    );

    const modifierIds = collectModifierEntityIds(
      menu.categories.flatMap((category) =>
        category.items.flatMap((item) =>
          item.modifierGroups.map((link) => link.modifierGroup),
        ),
      ),
    );

    const translations = await this.prisma.translation.findMany({
      where: {
        locale,
        OR: [
          {
            entityType: TranslationEntityType.MENU_CATEGORY,
            entityId: { in: categoryIds },
          },
          {
            entityType: TranslationEntityType.MENU_ITEM,
            entityId: { in: itemIds },
          },
          ...(modifierIds.length > 0
            ? [{ entityId: { in: modifierIds } }]
            : []),
        ],
      },
    });

    return mapQrMenu(menu, groupTranslationsByEntity(translations), locale);
  }
}
