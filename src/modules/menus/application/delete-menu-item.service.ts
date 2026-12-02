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
import {
  menuItemImagePath,
  removeMenuMediaObjects,
} from './menu-media-storage';

@Injectable()
export class DeleteMenuItemService {
  private readonly logger = new Logger(DeleteMenuItemService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(authUser: JwtPayload, menuItemId: string): Promise<void> {
    const item = await this.prisma.menuItem.findUnique({
      where: { id: menuItemId },
      select: {
        id: true,
        media: { select: { id: true }, take: 1 },
        menuCategory: {
          select: { menu: { select: { branchId: true, status: true } } },
        },
      },
    });

    if (!item) {
      throw new BadRequestException('El item indicado no existe.');
    }

    const { menu } = item.menuCategory;

    await this.branchAccessService.ensureAccess(authUser, menu.branchId, [
      Role.ADMIN,
    ]);

    if (menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden eliminar items de una carta en estado DRAFT.',
      );
    }

    await this.prisma.$transaction([
      this.prisma.translation.deleteMany({
        where: {
          entityType: TranslationEntityType.MENU_ITEM,
          entityId: menuItemId,
        },
      }),
      this.prisma.menuItem.deleteMany({ where: { id: menuItemId } }),
    ]);

    if (item.media.length > 0) {
      await removeMenuMediaObjects(
        this.supabaseService,
        [menuItemImagePath(menuItemId)],
        this.logger,
      );
    }
  }
}
