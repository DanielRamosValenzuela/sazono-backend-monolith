import { Injectable, NotFoundException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  TranslationEntityType,
} from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  ListMenusQueryDto,
  MenuDetailResponseDto,
} from '../presentation/http/dto/menus.dto';
import { keepReachableCategories } from './menu-category-tree';
import { PUBLISHED_MENU_READ_ROLES } from './menu-access-roles';
import { groupTranslationsByEntity, mapMenuDetail } from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { collectModifierEntityIds } from './modifier-translations';

@Injectable()
export class GetPublishedMenuForStaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListMenusQueryDto,
  ): Promise<MenuDetailResponseDto> {
    await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      PUBLISHED_MENU_READ_ROLES,
    );

    const settings = await this.prisma.branchSettings.findUnique({
      where: { branchId: query.branchId },
      select: {
        defaultMenu: {
          include: {
            categories: {
              where: { status: MenuCategoryStatus.ACTIVE },
              orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
              include: {
                items: {
                  orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
                  include: {
                    preparationStation: true,
                    media: { orderBy: { sortOrder: 'asc' } },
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
        },
      },
    });

    const menu = settings?.defaultMenu;

    if (!menu || menu.status !== MenuStatus.PUBLISHED) {
      throw new NotFoundException(
        'La sucursal no tiene una carta publicada disponible.',
      );
    }

    const reachable = {
      ...menu,
      categories: keepReachableCategories(menu.categories),
    };
    const categoryIds = reachable.categories.map((category) => category.id);
    const itemIds = reachable.categories.flatMap((category) =>
      category.items.map((item) => item.id),
    );
    const modifierIds = collectModifierEntityIds(
      reachable.categories.flatMap((category) =>
        category.items.flatMap((item) =>
          item.modifierGroups.map((link) => link.modifierGroup),
        ),
      ),
    );
    const translations =
      categoryIds.length + itemIds.length + modifierIds.length > 0
        ? await this.prisma.translation.findMany({
            where: {
              OR: [
                {
                  entityType: TranslationEntityType.MENU_CATEGORY,
                  entityId: { in: categoryIds },
                },
                {
                  entityType: TranslationEntityType.MENU_ITEM,
                  entityId: { in: itemIds },
                },
                { entityId: { in: modifierIds } },
              ],
            },
          })
        : [];

    return mapMenuDetail(
      reachable,
      true,
      groupTranslationsByEntity(translations),
      false,
      true,
    );
  }
}
