import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  MenuItemAvailabilityResponseDto,
  UpdateAvailabilityDto,
} from '../presentation/http/dto/menus.dto';
import {
  MENU_AVAILABILITY_ROLES,
  pickAvailabilityActorRole,
} from './menu-access-roles';
import { invalidateQrMenuCache } from './qr-menu-cache';

@Injectable()
export class UpdateMenuItemAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    dto: UpdateAvailabilityDto,
  ): Promise<MenuItemAvailabilityResponseDto> {
    const item = await this.prisma.menuItem.findUnique({
      where: { id: menuItemId },
      select: {
        id: true,
        isAvailable: true,
        menuCategory: {
          select: { menu: { select: { branchId: true, status: true } } },
        },
      },
    });

    if (!item) {
      throw new NotFoundException({
        code: 'MENU_ITEM_NOT_FOUND',
        message: 'El ítem indicado no existe.',
      });
    }

    const { branchId, status } = item.menuCategory.menu;

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      MENU_AVAILABILITY_ROLES,
    );

    if (status === MenuStatus.ARCHIVED) {
      throw new ConflictException(
        'No se puede cambiar la disponibilidad de un item de una carta archivada.',
      );
    }

    if (item.isAvailable === dto.isAvailable) {
      return { menuItemId, isAvailable: item.isAvailable };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.menuItem.update({
        where: { id: menuItemId },
        data: { isAvailable: dto.isAvailable },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: pickAvailabilityActorRole(context.roles),
        action: 'MENU_ITEM_AVAILABILITY_CHANGED',
        entityType: 'MENU_ITEM',
        entityId: menuItemId,
        before: { isAvailable: item.isAvailable },
        after: { isAvailable: dto.isAvailable },
      });
    });

    await invalidateQrMenuCache(this.cache, branchId);

    return { menuItemId, isAvailable: dto.isAvailable };
  }
}
