import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, MenuStatus, TranslationEntityType } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { UpsertItemTranslationDto } from '../presentation/http/dto/menus.dto';
import { acquireMenuLock } from './acquire-menu-lock';
import { parseTranslationLocale } from './translation-locale';

@Injectable()
export class UpsertMenuItemTranslationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    rawLocale: string,
    dto: UpsertItemTranslationDto,
  ): Promise<{ locale: string; name: string; description: string | null }> {
    const locale = parseTranslationLocale(rawLocale);

    const item = await this.prisma.menuItem.findUnique({
      where: {
        id: menuItemId,
      },
      include: {
        menuCategory: {
          include: {
            menu: true,
          },
        },
      },
    });

    if (!item) {
      throw new NotFoundException({
        message: 'El ítem indicado no existe.',
        code: 'MENU_ITEM_NOT_FOUND',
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

    const description = dto.description?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      await acquireMenuLock(
        tx,
        `translation:${TranslationEntityType.MENU_ITEM}:${menuItemId}:${locale}`,
      );

      await tx.translation.deleteMany({
        where: {
          entityType: TranslationEntityType.MENU_ITEM,
          entityId: menuItemId,
          locale,
          fieldName: {
            in: ['name', 'description'],
          },
        },
      });

      await tx.translation.create({
        data: {
          entityType: TranslationEntityType.MENU_ITEM,
          entityId: menuItemId,
          locale,
          fieldName: 'name',
          translatedValue: dto.name.trim(),
        },
      });

      if (description) {
        await tx.translation.create({
          data: {
            entityType: TranslationEntityType.MENU_ITEM,
            entityId: menuItemId,
            locale,
            fieldName: 'description',
            translatedValue: description,
          },
        });
      }
    });

    return { locale, name: dto.name.trim(), description };
  }
}
