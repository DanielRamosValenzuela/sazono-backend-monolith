import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Role, MenuStatus, PreparationStationStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { mapMenuItemModifierGroups } from './menu-mapper';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import type {
  MenuItemResponseDto,
  UpdateMenuItemDto,
} from '../presentation/http/dto/menus.dto';

@Injectable()
export class UpdateMenuItemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    dto: UpdateMenuItemDto,
  ): Promise<MenuItemResponseDto> {
    const item = await this.prisma.menuItem.findUnique({
      relationLoadStrategy: 'join',
      where: {
        id: menuItemId,
      },
      include: {
        menuCategory: {
          include: {
            menu: true,
          },
        },
      },
    });

    if (!item) {
      throw new BadRequestException('El item indicado no existe.');
    }

    const branchId = item.menuCategory.menu.branchId;

    await this.branchAccessService.ensureAccess(authUser, branchId, [
      Role.ADMIN,
    ]);

    if (item.menuCategory.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar items sobre una carta en estado DRAFT.',
      );
    }

    if (
      dto.preparationStationId !== undefined &&
      dto.preparationStationId !== item.preparationStationId
    ) {
      const station = await this.prisma.preparationStation.findUnique({
        where: {
          id: dto.preparationStationId,
        },
      });

      if (!station || station.branchId !== branchId) {
        throw new BadRequestException(
          'La estacion indicada no pertenece a la sucursal de la carta.',
        );
      }

      if (station.status !== PreparationStationStatus.ACTIVE) {
        throw new BadRequestException(
          'La estacion indicada no esta activa para asignar items.',
        );
      }
    }

    const updated = await this.prisma.menuItem.update({
      relationLoadStrategy: 'join',
      where: {
        id: menuItemId,
      },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() || null }
          : {}),
        ...(dto.price !== undefined ? { price: dto.price } : {}),
        ...(dto.sku !== undefined ? { sku: dto.sku.trim() || null } : {}),
        ...(dto.itemType !== undefined ? { itemType: dto.itemType } : {}),
        ...(dto.preparationStationId !== undefined
          ? { preparationStationId: dto.preparationStationId }
          : {}),
        ...(dto.isAvailable !== undefined
          ? { isAvailable: dto.isAvailable }
          : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
      include: {
        preparationStation: true,
        media: {
          orderBy: {
            sortOrder: 'asc',
          },
        },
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
      imageUrl: updated.media[0]?.url ?? null,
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
