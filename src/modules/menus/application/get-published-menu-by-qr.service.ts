import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  TableStatus,
  TranslationEntityType,
} from '@prisma/client';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { isQrBranchAvailable } from '../../floor/domain/qr-branch-availability';
import { keepReachableCategories } from './menu-category-tree';
import {
  groupTranslationsByEntity,
  mapMenuDetail,
  toQrMenuContent,
} from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import type { QrMenuResponseDto } from '../presentation/http/dto/menus.dto';

const QR_MENU_CACHE_TTL_MS = 30_000;
const SUPPORTED_LOCALE_PATTERN = /^[a-z]{2}$/;

type QrMenuContent = Omit<
  QrMenuResponseDto,
  'qrOrderingEnabled' | 'table' | 'restaurantName' | 'branchName'
>;

@Injectable()
export class GetPublishedMenuByQrService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(qrToken: string, locale?: string): Promise<QrMenuResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
      select: {
        isVirtual: true,
        status: true,
        code: true,
        name: true,
        branch: {
          select: {
            name: true,
            status: true,
            restaurant: { select: { name: true, status: true } },
            settings: {
              select: {
                qrOrderingEnabled: true,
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

    const qrContext = {
      qrOrderingEnabled: table.branch.settings?.qrOrderingEnabled ?? true,
      table: { code: table.code, name: table.name },
      restaurantName: table.branch.restaurant.name,
      branchName: table.branch.name,
    };
    const translationLocale =
      locale &&
      locale !== defaultMenu.defaultLanguage &&
      SUPPORTED_LOCALE_PATTERN.test(locale)
        ? locale
        : undefined;
    const cacheKey = `qr-menu:${defaultMenu.id}:${defaultMenu.version}:${translationLocale ?? 'default'}`;
    const cached = await this.cache.get<QrMenuContent>(cacheKey);

    if (cached) {
      return { ...cached, ...qrContext };
    }

    const content = await this.buildMenu(defaultMenu.id, translationLocale);
    await this.cache.set(cacheKey, content, QR_MENU_CACHE_TTL_MS);

    return { ...content, ...qrContext };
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
              },
              orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
              include: {
                preparationStation: true,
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
      return toQrMenuContent(mapMenuDetail(menu, true, undefined, true));
    }

    const categoryIds = menu.categories.map((category) => category.id);
    const itemIds = menu.categories.flatMap((category) =>
      category.items.map((item) => item.id),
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
        ],
      },
    });

    const translationsByEntity = groupTranslationsByEntity(translations);
    const detail = mapMenuDetail(menu, true, translationsByEntity, true);

    return toQrMenuContent({
      ...detail,
      categories: detail.categories.map((category) => {
        const categoryTranslation = translationsByEntity
          .get(category.menuCategoryId)
          ?.find((entry) => entry.locale === locale);

        return {
          ...category,
          name: categoryTranslation?.name || category.name,
          translations: [],
          items: category.items.map((item) => {
            const itemTranslation = translationsByEntity
              .get(item.menuItemId)
              ?.find((entry) => entry.locale === locale);

            return {
              ...item,
              name: itemTranslation?.name || item.name,
              description: itemTranslation?.description || item.description,
              translations: [],
            };
          }),
        };
      }),
    });
  }
}
