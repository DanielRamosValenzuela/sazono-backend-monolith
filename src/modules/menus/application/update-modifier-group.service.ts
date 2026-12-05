import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ModifierSelectionType, Role } from '@prisma/client';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  assertValidGroupShape,
  modifierGroupDepth,
} from '../domain/modifier-tree';
import {
  MODIFIER_GROUP_ANCESTRY_INCLUDE,
  MODIFIER_GROUP_TREE_INCLUDE,
} from './modifier-group-include';
import { mapModifierGroup } from './menu-mapper';
import { invalidateQrMenuCache } from './qr-menu-cache';
import type {
  ModifierGroupResponseDto,
  UpdateModifierGroupDto,
} from '../presentation/http/dto/menus.dto';

@Injectable()
export class UpdateModifierGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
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
    const isSingleChoice = nextSelectionType === ModifierSelectionType.ONE;
    const nextMaxSelect =
      dto.maxSelect !== undefined
        ? dto.maxSelect
        : isSingleChoice
          ? 1
          : group.maxSelect;
    const shapeChanged =
      dto.selectionType !== undefined ||
      dto.minSelect !== undefined ||
      dto.maxSelect !== undefined;

    if (shapeChanged) {
      assertValidGroupShape({
        selectionType: nextSelectionType,
        minSelect: dto.minSelect ?? group.minSelect,
        maxSelect: nextMaxSelect,
      });
    }

    const updated = await this.prisma.modifierGroup.update({
      where: { id: modifierGroupId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.selectionType !== undefined
          ? { selectionType: dto.selectionType }
          : {}),
        ...(dto.minSelect !== undefined ? { minSelect: dto.minSelect } : {}),
        ...(shapeChanged
          ? { maxSelect: isSingleChoice ? 1 : nextMaxSelect }
          : {}),
        ...(dto.isRequired !== undefined ? { isRequired: dto.isRequired } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
      include: MODIFIER_GROUP_TREE_INCLUDE,
    });

    await invalidateQrMenuCache(this.cache, group.branchId);

    return mapModifierGroup(updated, modifierGroupDepth(group));
  }
}
