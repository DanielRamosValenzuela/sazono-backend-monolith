import { Injectable, NotFoundException } from '@nestjs/common';
import { MenuCategoryStatus, MenuStatus } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  ListMenusQueryDto,
  MenuDetailResponseDto,
} from '../presentation/http/dto/menus.dto';
import { keepReachableCategories } from './menu-category-tree';
import { PUBLISHED_MENU_READ_ROLES } from './menu-access-roles';
import { mapMenuDetail } from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';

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

    return mapMenuDetail(
      { ...menu, categories: keepReachableCategories(menu.categories) },
      true,
    );
  }
}
