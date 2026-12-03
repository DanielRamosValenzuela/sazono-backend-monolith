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
export class DeleteMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly supabaseService: SupabaseService,
  ) {}

  async execute(authUser: JwtPayload, menuId: string): Promise<void> {
    const menu = await this.prisma.menu.findUnique({
      where: { id: menuId },
      include: {
        categories: {
          select: {
            id: true,
            parentId: true,
            items: {
              select: { id: true, media: { select: { url: true } } },
            },
          },
        },
      },
    });

    if (!menu) {
      throw new NotFoundException({
        message: 'La carta indicada no existe.',
        code: 'MENU_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      menu.branchId,
      [Role.ADMIN],
    );

    if (menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se puede eliminar una carta en estado DRAFT. Las cartas publicadas o archivadas se conservan.',
      );
    }

    const parentById = new Map(
      menu.categories.map((category) => [category.id, category.parentId]),
    );
    const levels: string[][] = [];

    for (const category of menu.categories) {
      let depth = 0;
      let parentId = category.parentId;

      while (parentId && depth <= menu.categories.length) {
        depth += 1;
        parentId = parentById.get(parentId) ?? null;
      }

      (levels[depth] ??= []).push(category.id);
    }

    const itemIds = menu.categories.flatMap((category) =>
      category.items.map((item) => item.id),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.translation.deleteMany({
        where: {
          OR: [
            {
              entityType: TranslationEntityType.MENU_CATEGORY,
              entityId: { in: menu.categories.map((category) => category.id) },
            },
            {
              entityType: TranslationEntityType.MENU_ITEM,
              entityId: { in: itemIds },
            },
          ],
        },
      });

      for (let depth = levels.length - 1; depth >= 0; depth -= 1) {
        await tx.menuCategory.deleteMany({
          where: { id: { in: levels[depth] } },
        });
      }

      await tx.menu.delete({ where: { id: menu.id } });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: menu.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'MENU_DELETED',
        entityType: 'Menu',
        entityId: menu.id,
        before: {
          name: menu.name,
          status: menu.status,
          categories: menu.categories.length,
          items: itemIds.length,
        },
      });
    });

    await removeUnreferencedMenuItemMedia(
      this.prisma,
      this.supabaseService,
      menu.categories.flatMap((category) =>
        category.items.flatMap((item) => item.media.map((row) => row.url)),
      ),
    );
  }
}
