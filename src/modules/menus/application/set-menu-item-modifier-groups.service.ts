import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { lockMenuItem } from './lock-menu-item';
import { mapModifierGroup } from './menu-mapper';
import type {
  ModifierGroupResponseDto,
  SetMenuItemModifierGroupsDto,
} from '../presentation/http/dto/menus.dto';

@Injectable()
export class SetMenuItemModifierGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    dto: SetMenuItemModifierGroupsDto,
  ): Promise<ModifierGroupResponseDto[]> {
    const item = await this.prisma.menuItem.findUnique({
      relationLoadStrategy: 'join',
      where: { id: menuItemId },
      include: {
        menuCategory: {
          include: {
            menu: true,
          },
        },
      },
    });

    if (!item) {
      throw new NotFoundException({
        message: 'El ítem indicado no existe.',
        code: 'MENU_ITEM_NOT_FOUND',
      });
    }

    const branchId = item.menuCategory.menu.branchId;

    await this.branchAccessService.ensureAccess(authUser, branchId, [
      Role.ADMIN,
    ]);

    if (item.menuCategory.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar los modificadores de un item sobre una carta en estado DRAFT.',
      );
    }

    const uniqueGroupIds = [...new Set(dto.modifierGroupIds)];

    const groups = await this.prisma.modifierGroup.findMany({
      relationLoadStrategy: 'join',
      where: {
        id: { in: uniqueGroupIds },
        branchId,
      },
      include: MODIFIER_GROUP_TREE_INCLUDE,
    });

    if (groups.some((group) => group.parentOptionId !== null)) {
      throw new BadRequestException(
        'Un sub-grupo se asocia desde su opcion, no desde el item.',
      );
    }

    if (groups.length !== uniqueGroupIds.length) {
      throw new BadRequestException(
        'Uno de los grupos de modificadores indicados no pertenece a la sucursal de la carta.',
      );
    }

    const groupsById = new Map(groups.map((group) => [group.id, group]));

    await this.prisma.$transaction(async (tx) => {
      if (!(await lockMenuItem(tx, menuItemId))) {
        throw new NotFoundException({
          code: 'MENU_ITEM_NOT_FOUND',
          message: 'El ítem indicado no existe.',
        });
      }

      await tx.menuItemModifierGroup.deleteMany({
        where: { menuItemId },
      });
      await tx.menuItemModifierGroup.createMany({
        data: uniqueGroupIds.map((modifierGroupId, index) => ({
          menuItemId,
          modifierGroupId,
          sortOrder: index,
        })),
      });
    });

    return uniqueGroupIds.map((modifierGroupId) =>
      mapModifierGroup(groupsById.get(modifierGroupId)!),
    );
  }
}
