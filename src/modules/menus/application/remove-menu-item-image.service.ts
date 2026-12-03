import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, MenuStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { mapMenuItemModifierGroups } from './menu-mapper';
import { removeUnsharedMenuItemMedia } from './menu-media-storage';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import type { MenuItemResponseDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class RemoveMenuItemImageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
  ): Promise<MenuItemResponseDto> {
    const item = await this.prisma.menuItem.findUnique({
      where: {
        id: menuItemId,
      },
      include: {
        menuCategory: {
          include: {
            menu: true,
          },
        },
        media: {
          select: {
            url: true,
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

    await this.branchAccessService.ensureAccess(
      authUser,
      item.menuCategory.menu.branchId,
      [Role.ADMIN],
    );

    if (item.menuCategory.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar imagenes sobre una carta en estado DRAFT.',
      );
    }

    await this.prisma.menuItemMedia.deleteMany({
      where: {
        menuItemId,
      },
    });

    await removeUnsharedMenuItemMedia(
      this.prisma,
      this.supabaseService,
      menuItemId,
      item.media.map((row) => row.url),
    );

    const updated = await this.prisma.menuItem.findUniqueOrThrow({
      relationLoadStrategy: 'join',
      where: {
        id: menuItemId,
      },
      include: {
        preparationStation: true,
        media: true,
        modifierGroups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
          },
        },
      },
    });

    return {
      menuItemId: updated.id,
      menuCategoryId: updated.menuCategoryId,
      name: updated.name,
      description: updated.description,
      price: updated.price.toString(),
      sku: updated.sku,
      itemType: updated.itemType,
      isAvailable: updated.isAvailable,
      sortOrder: updated.sortOrder,
      imageUrl: null,
      dietaryTags: updated.dietaryTags,
      preparationStation: {
        preparationStationId: updated.preparationStation.id,
        name: updated.preparationStation.name,
        stationType: updated.preparationStation.stationType,
        status: updated.preparationStation.status,
      },
      modifierGroups: mapMenuItemModifierGroups(updated.modifierGroups),
    };
  }
}
