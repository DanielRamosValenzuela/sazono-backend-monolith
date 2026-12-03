import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ModifierSelectionType, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { modifierGroupDepth } from '../domain/modifier-tree';
import {
  MODIFIER_GROUP_ANCESTRY_INCLUDE,
  MODIFIER_GROUP_TREE_INCLUDE,
} from './modifier-group-include';
import { mapModifierGroup } from './menu-mapper';
import type {
  ModifierGroupResponseDto,
  UpdateModifierGroupDto,
} from '../presentation/http/dto/menus.dto';

@Injectable()
export class UpdateModifierGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    modifierGroupId: string,
    dto: UpdateModifierGroupDto,
  ): Promise<ModifierGroupResponseDto> {
    const group = await this.prisma.modifierGroup.findUnique({
      where: { id: modifierGroupId },
      include: MODIFIER_GROUP_ANCESTRY_INCLUDE,
    });

    if (!group) {
      throw new NotFoundException({
        message: 'El grupo de modificadores indicado no existe.',
        code: 'MODIFIER_GROUP_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(authUser, group.branchId, [
      Role.ADMIN,
    ]);

    const nextSelectionType = dto.selectionType ?? group.selectionType;
    const selectionChanged =
      dto.selectionType !== undefined ||
      dto.minSelect !== undefined ||
      dto.maxSelect !== undefined;
    const singleChoice =
      nextSelectionType === ModifierSelectionType.ONE && selectionChanged;
    const requestedMinSelect = dto.minSelect ?? group.minSelect;
    const nextMinSelect = singleChoice
      ? Math.min(requestedMinSelect, 1)
      : requestedMinSelect;
    const nextMaxSelect = singleChoice
      ? 1
      : dto.maxSelect === undefined
        ? group.maxSelect
        : (dto.maxSelect ?? null);

    if (nextMaxSelect !== null && nextMaxSelect < nextMinSelect) {
      throw new BadRequestException(
        'El máximo de selecciones no puede ser menor que el mínimo.',
      );
    }

    const updated = await this.prisma.modifierGroup.update({
      where: { id: modifierGroupId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.selectionType !== undefined
          ? { selectionType: dto.selectionType }
          : {}),
        ...(selectionChanged
          ? { minSelect: nextMinSelect, maxSelect: nextMaxSelect }
          : {}),
        ...(dto.isRequired !== undefined ? { isRequired: dto.isRequired } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
      include: MODIFIER_GROUP_TREE_INCLUDE,
    });

    return mapModifierGroup(updated, modifierGroupDepth(group));
  }
}
