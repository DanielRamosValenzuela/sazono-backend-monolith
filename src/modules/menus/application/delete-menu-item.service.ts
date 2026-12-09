import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Role, TranslationEntityType } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { removeUnreferencedMenuItemMedia } from './menu-media-storage';

@Injectable()
export class DeleteMenuItemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(authUser: JwtPayload, menuItemId: string): Promise<void> {
    const item = await this.prisma.menuItem.findUnique({
      where: { id: menuItemId },
      select: {
        id: true,
        name: true,
        media: { select: { url: true } },
        menuCategory: {
          select: { menu: { select: { branchId: true, status: true } } },
        },
      },
    });

    if (!item) {
      throw new NotFoundException({
        message: 'El ítem indicado no existe.',
        code: 'MENU_ITEM_NOT_FOUND',
      });
    }

    const { menu } = item.menuCategory;

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      menu.branchId,
      [Role.ADMIN],
    );

    if (menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden eliminar items de una carta en estado DRAFT.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.translation.deleteMany({
        where: {
          entityType: TranslationEntityType.MENU_ITEM,
          entityId: menuItemId,
        },
      });
      await tx.menuItem.deleteMany({ where: { id: menuItemId } });
      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: menu.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'MENU_ITEM_DELETED',
        entityType: 'MENU_ITEM',
        entityId: menuItemId,
        before: { name: item.name },
      });
    });

    await removeUnreferencedMenuItemMedia(
      this.prisma,
      this.supabaseService,
      item.media.map((row) => row.url),
    );
  }
}
