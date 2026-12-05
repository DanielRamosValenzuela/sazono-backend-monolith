import {
  NotFoundException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { MenuStatus, Role, TranslationEntityType } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { parseTranslationLocale } from './translation-locale';

@Injectable()
export class DeleteMenuItemTranslationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    rawLocale: string,
  ): Promise<void> {
    const locale = parseTranslationLocale(rawLocale);

    const item = await this.prisma.menuItem.findUnique({
      where: { id: menuItemId },
      include: { menuCategory: { include: { menu: true } } },
    });

    if (!item) {
      throw new NotFoundException({
        code: 'MENU_ITEM_NOT_FOUND',
        message: 'El ítem indicado no existe.',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      item.menuCategory.menu.branchId,
      [Role.ADMIN],
    );

    if (item.menuCategory.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar traducciones sobre una carta en estado DRAFT.',
      );
    }

    await this.prisma.translation.deleteMany({
      where: {
        entityType: TranslationEntityType.MENU_ITEM,
        entityId: menuItemId,
        locale,
      },
    });
  }
}
