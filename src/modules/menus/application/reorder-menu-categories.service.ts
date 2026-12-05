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
import type { ReorderMenuCategoriesDto } from '../presentation/http/dto/menus.dto';

@Injectable()
export class ReorderMenuCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuId: string,
    dto: ReorderMenuCategoriesDto,
  ): Promise<{ reorderedCount: number }> {
    const menu = await this.prisma.menu.findUnique({
      relationLoadStrategy: 'join',
      where: {
        id: menuId,
      },
      include: {
        categories: {
          select: {
            id: true,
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

    await this.branchAccessService.ensureAccess(authUser, menu.branchId, [
      Role.ADMIN,
    ]);

    if (menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException({
        message:
          'Solo se pueden reordenar categorías sobre una carta en estado DRAFT.',
        code: 'MENU_NOT_DRAFT',
      });
    }

    const existingIds = new Set(menu.categories.map((category) => category.id));
    const requestedIds = new Set(dto.orderedCategoryIds);

    if (
      existingIds.size !== dto.orderedCategoryIds.length ||
      existingIds.size !== requestedIds.size ||
      ![...existingIds].every((id) => requestedIds.has(id))
    ) {
      throw new BadRequestException({
        message:
          'La lista de categorías no coincide con las categorías actuales de la carta.',
        code: 'MENU_REORDER_MISMATCH',
      });
    }

    const reorderedCount = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE menu_categories AS category
      SET sort_order = (ordered.position - 1)::int, updated_at = now()
      FROM unnest(${dto.orderedCategoryIds}::uuid[]) WITH ORDINALITY AS ordered(id, position)
      WHERE category.id = ordered.id
        AND category.menu_id = ${menuId}::uuid
    `);

    if (reorderedCount !== dto.orderedCategoryIds.length) {
      throw new ConflictException({
        message:
          'La carta cambió mientras se ordenaba. Actualiza la carta e inténtalo de nuevo.',
        code: 'MENU_REORDER_STALE',
      });
    }

    return { reorderedCount };
  }
}
