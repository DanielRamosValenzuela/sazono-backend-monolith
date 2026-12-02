import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { MenuStatus, Role, TranslationEntityType } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { DeleteMenuCategoryQueryDto } from '../presentation/http/dto/menus.dto';
import {
  menuItemImagePath,
  removeMenuMediaObjects,
} from './menu-media-storage';

@Injectable()
export class DeleteMenuCategoryService {
  private readonly logger = new Logger(DeleteMenuCategoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuCategoryId: string,
    query: DeleteMenuCategoryQueryDto,
  ): Promise<void> {
    const category = await this.prisma.menuCategory.findUnique({
      where: { id: menuCategoryId },
      select: {
        id: true,
        menu: { select: { branchId: true, status: true } },
        _count: { select: { children: true } },
        items: {
          select: { id: true, media: { select: { id: true }, take: 1 } },
        },
      },
    });

    if (!category) {
      throw new BadRequestException('La categoria indicada no existe.');
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      category.menu.branchId,
      [Role.ADMIN],
    );

    if (category.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden eliminar categorias de una carta en estado DRAFT.',
      );
    }

    if (category._count.children > 0) {
      throw new ConflictException({
        message:
          'La categoría tiene subcategorías. Elimínalas o muévelas primero.',
        code: 'CATEGORY_HAS_CHILDREN',
        childCount: category._count.children,
      });
    }

    if (category.items.length > 0 && query.cascade !== 'true') {
      throw new ConflictException({
        message: `La categoría tiene ${category.items.length} producto(s). Confirma para eliminarla junto con ellos.`,
        code: 'CATEGORY_HAS_ITEMS',
        itemCount: category.items.length,
      });
    }

    const itemIds = category.items.map((item) => item.id);

    await this.prisma.$transaction([
      this.prisma.translation.deleteMany({
        where: {
          OR: [
            {
              entityType: TranslationEntityType.MENU_CATEGORY,
              entityId: menuCategoryId,
            },
            {
              entityType: TranslationEntityType.MENU_ITEM,
              entityId: { in: itemIds },
            },
          ],
        },
      }),
      this.prisma.menuCategory.deleteMany({ where: { id: menuCategoryId } }),
    ]);

    await removeMenuMediaObjects(
      this.supabaseService,
      category.items
        .filter((item) => item.media.length > 0)
        .map((item) => menuItemImagePath(item.id)),
      this.logger,
    );
  }
}
