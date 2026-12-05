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
export class DeleteMenuCategoryTranslationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuCategoryId: string,
    rawLocale: string,
  ): Promise<void> {
    const locale = parseTranslationLocale(rawLocale);

    const category = await this.prisma.menuCategory.findUnique({
      where: { id: menuCategoryId },
      include: { menu: true },
    });

    if (!category) {
      throw new NotFoundException({
        code: 'MENU_CATEGORY_NOT_FOUND',
        message: 'La categoría indicada no existe.',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      category.menu.branchId,
      [Role.ADMIN],
    );

    if (category.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar traducciones sobre una carta en estado DRAFT.',
      );
    }

    await this.prisma.translation.deleteMany({
      where: {
        entityType: TranslationEntityType.MENU_CATEGORY,
        entityId: menuCategoryId,
        locale,
      },
    });
  }
}
