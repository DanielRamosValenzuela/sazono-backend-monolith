import { Injectable, NotFoundException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  PreparationStationStatus,
  TableStatus,
  TranslationEntityType,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { keepReachableCategories } from './menu-category-tree';
import { groupTranslationsByEntity, mapQrMenu } from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import type { QrMenuResponseDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class GetPublishedMenuByQrService {
  constructor(private readonly prisma: PrismaService) {}
  async execute(qrToken: string, locale?: string): Promise<QrMenuResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
      include: {
        branch: {
          include: {
            settings: {
              include: {
                defaultMenu: true,
              },
            },
          },
        },
      },
    });

    if (!table || table.isVirtual || table.status === TableStatus.DISABLED) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const defaultMenu = table.branch.settings?.defaultMenu;

    if (!defaultMenu || defaultMenu.status !== MenuStatus.PUBLISHED) {
      throw new NotFoundException(
        'La sucursal no tiene una carta publicada disponible.',
      );
    }

    const storedMenu = await this.prisma.menu.findUniqueOrThrow({
      where: {
        id: defaultMenu.id,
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

    const qrOrderingEnabled = table.branch.settings?.qrOrderingEnabled ?? true;

    const menu = {
      ...storedMenu,
      categories: keepReachableCategories(storedMenu.categories),
    };

    if (!locale || locale === menu.defaultLanguage) {
      return mapQrMenu(menu, qrOrderingEnabled);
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

    return mapQrMenu(
      menu,
      qrOrderingEnabled,
      groupTranslationsByEntity(translations),
      locale,
    );
  }
}
