import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { ReorderMenuItemsDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class ReorderMenuItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuCategoryId: string,
    dto: ReorderMenuItemsDto,
  ): Promise<{ reorderedCount: number }> {
    const category = await this.prisma.menuCategory.findUnique({
      relationLoadStrategy: 'join',
      where: {
        id: menuCategoryId,
      },
      include: {
        menu: true,
        items: {
          select: {
            id: true,
          },
        },
      },
    });

    if (!category) {
      throw new NotFoundException({
        message: 'La categoría indicada no existe.',
        code: 'MENU_CATEGORY_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      category.menu.branchId,
      [Role.ADMIN],
    );

    if (category.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden reordenar items sobre una carta en estado DRAFT.',
      );
    }

    const existingIds = new Set(category.items.map((item) => item.id));
    const requestedIds = new Set(dto.orderedItemIds);

    if (
      existingIds.size !== requestedIds.size ||
      ![...existingIds].every((id) => requestedIds.has(id))
    ) {
      throw new BadRequestException(
        'La lista de items no coincide con los items actuales de la categoria.',
      );
    }

    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE menu_items AS item
      SET sort_order = (ordered.position - 1)::int, updated_at = now()
      FROM unnest(${dto.orderedItemIds}::uuid[]) WITH ORDINALITY AS ordered(id, position)
      WHERE item.id = ordered.id
        AND item.menu_category_id = ${menuCategoryId}::uuid
    `);

    return { reorderedCount: dto.orderedItemIds.length };
  }
}
