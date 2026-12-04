import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { mapModifierOption } from './menu-mapper';
import { invalidateQrMenuCache } from './qr-menu-cache';
import type {
  ModifierOptionResponseDto,
  UpdateModifierOptionDto,
} from '../presentation/http/dto/menus.dto';

type AuditScalar = string | number | boolean;

@Injectable()
export class UpdateModifierOptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(
    authUser: JwtPayload,
    modifierOptionId: string,
    dto: UpdateModifierOptionDto,
  ): Promise<ModifierOptionResponseDto> {
    const option = await this.prisma.modifierOption.findUnique({
      where: { id: modifierOptionId },
      include: {
        modifierGroup: true,
      },
    });

    if (!option) {
      throw new NotFoundException({
        message: 'La opción de modificador indicada no existe.',
        code: 'MODIFIER_OPTION_NOT_FOUND',
      });
    }

    const { branchId } = option.modifierGroup;
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      [Role.ADMIN],
    );

    const data: Prisma.ModifierOptionUpdateInput = {};
    const before: Record<string, AuditScalar> = {};
    const after: Record<string, AuditScalar> = {};

    if (dto.name !== undefined && dto.name.trim() !== option.name) {
      data.name = dto.name.trim();
      before.name = option.name;
      after.name = data.name;
    }

    if (
      dto.priceDelta !== undefined &&
      !new Prisma.Decimal(option.priceDelta).equals(dto.priceDelta)
    ) {
      data.priceDelta = dto.priceDelta;
      before.priceDelta = new Prisma.Decimal(option.priceDelta).toString();
      after.priceDelta = new Prisma.Decimal(dto.priceDelta).toString();
    }

    if (
      dto.isAvailable !== undefined &&
      dto.isAvailable !== option.isAvailable
    ) {
      data.isAvailable = dto.isAvailable;
      before.isAvailable = option.isAvailable;
      after.isAvailable = dto.isAvailable;
    }

    if (dto.sortOrder !== undefined && dto.sortOrder !== option.sortOrder) {
      data.sortOrder = dto.sortOrder;
      before.sortOrder = option.sortOrder;
      after.sortOrder = dto.sortOrder;
    }

    if (Object.keys(after).length === 0) {
      return mapModifierOption(option);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.modifierOption.update({
        where: { id: modifierOptionId },
        data,
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'MODIFIER_OPTION_UPDATED',
        entityType: 'MODIFIER_OPTION',
        entityId: modifierOptionId,
        before,
        after,
      });

      return saved;
    });

    await invalidateQrMenuCache(this.cache, branchId);

    return mapModifierOption(updated);
  }
}
