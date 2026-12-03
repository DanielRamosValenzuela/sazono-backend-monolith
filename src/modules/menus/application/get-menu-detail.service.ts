import { Injectable, NotFoundException } from '@nestjs/common';
import { Role, TranslationEntityType } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { groupTranslationsByEntity, mapMenuDetail } from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { MenuDetailResponseDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class GetMenuDetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuId: string,
  ): Promise<MenuDetailResponseDto> {
    const head = await this.prisma.menu.findUnique({
      where: {
        id: menuId,
      },
      select: {
        branchId: true,
        branch: {
          select: { settings: { select: { defaultMenuId: true } } },
        },
        categories: {
          select: { id: true, items: { select: { id: true } } },
        },
      },
    });

    if (!head) {
      throw new NotFoundException({
        message: 'La carta indicada no existe.',
        code: 'MENU_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(authUser, head.branchId, [
      Role.ADMIN,
      Role.WAITER,
    ]);

    const categoryIds = head.categories.map((category) => category.id);
    const itemIds = head.categories.flatMap((category) =>
      category.items.map((item) => item.id),
    );

    const [menu, translations] = await Promise.all([
      this.prisma.menu.findUnique({
        where: {
          id: menuId,
        },
        include: {
          categories: {
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            include: {
              items: {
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
      }),
      this.prisma.translation.findMany({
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
          ],
        },
      }),
    ]);

    if (!menu) {
      throw new NotFoundException({
        message: 'La carta indicada no existe.',
        code: 'MENU_NOT_FOUND',
      });
    }

    return mapMenuDetail(
      menu,
      head.branch.settings?.defaultMenuId === menu.id,
      groupTranslationsByEntity(translations),
    );
  }
}
