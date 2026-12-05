import { Injectable, NotFoundException } from '@nestjs/common';
import { MenuCategoryStatus, MenuStatus } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { safeTimeZone } from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { partitionCategoriesBySchedule } from '../domain/availability-schedule';
import type {
  ListMenusQueryDto,
  StaffPublishedMenuResponseDto,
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
    private readonly branchTimezoneService: BranchTimezoneService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListMenusQueryDto,
  ): Promise<StaffPublishedMenuResponseDto> {
    await this.branchAccessService.ensureAccess(
      authUser,
      query.branchId,
      PUBLISHED_MENU_READ_ROLES,
    );

    const [settings, clock] = await Promise.all([
      this.prisma.branchSettings.findUnique({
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
                          modifierGroup: {
                            include: MODIFIER_GROUP_TREE_INCLUDE,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.branchTimezoneService.findClock(query.branchId),
    ]);

    const menu = settings?.defaultMenu;

    if (!menu || menu.status !== MenuStatus.PUBLISHED) {
      throw new NotFoundException(
        'La sucursal no tiene una carta publicada disponible.',
      );
    }

    const timeZone = safeTimeZone(clock?.timeZone);
    const { visibleIds, hidden, hasSchedule } = partitionCategoriesBySchedule(
      menu.categories.map((category) => ({
        id: category.id,
        parentId: category.parentId,
        name: category.name,
        availability: category.availability,
        hasItems: category.items.length > 0,
      })),
      new Date(),
      timeZone,
    );

    return {
      ...mapMenuDetail(
        {
          ...menu,
          categories: keepReachableCategories(
            menu.categories.filter((category) => visibleIds.has(category.id)),
          ),
        },
        true,
      ),
      scheduleHidden: hidden.map((category) => ({
        menuCategoryId: category.id,
        name: category.name,
        nextAvailableAt: category.nextAvailableAt?.toISOString() ?? null,
      })),
      timeZone,
      hasSchedule,
    };
  }
}
