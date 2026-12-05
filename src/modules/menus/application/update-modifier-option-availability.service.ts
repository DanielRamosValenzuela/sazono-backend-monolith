import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  ModifierOptionResponseDto,
  UpdateAvailabilityDto,
} from '../presentation/http/dto/menus.dto';
import {
  MENU_AVAILABILITY_ROLES,
  pickAvailabilityActorRole,
} from './menu-access-roles';
import { mapModifierOption } from './menu-mapper';
import { invalidateQrMenuCache } from './qr-menu-cache';

@Injectable()
export class UpdateModifierOptionAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(
    authUser: JwtPayload,
    modifierOptionId: string,
    dto: UpdateAvailabilityDto,
  ): Promise<ModifierOptionResponseDto> {
    const option = await this.prisma.modifierOption.findUnique({
      where: { id: modifierOptionId },
      include: { modifierGroup: { select: { branchId: true } } },
    });

    if (!option) {
      throw new NotFoundException({
        code: 'MODIFIER_OPTION_NOT_FOUND',
        message: 'La opción de modificador indicada no existe.',
      });
    }

    const { branchId } = option.modifierGroup;

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      MENU_AVAILABILITY_ROLES,
    );

    if (option.isAvailable === dto.isAvailable) {
      return mapModifierOption(option);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.modifierOption.update({
        where: { id: modifierOptionId },
        data: { isAvailable: dto.isAvailable },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: pickAvailabilityActorRole(context.roles),
        action: 'MODIFIER_OPTION_AVAILABILITY_CHANGED',
        entityType: 'MODIFIER_OPTION',
        entityId: modifierOptionId,
        before: { isAvailable: option.isAvailable },
        after: { isAvailable: dto.isAvailable },
      });

      return saved;
    });

    await invalidateQrMenuCache(this.cache, branchId);

    return mapModifierOption(updated);
  }
}
