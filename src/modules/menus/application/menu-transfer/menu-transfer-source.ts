import { NotFoundException } from '@nestjs/common';
import { TranslationEntityType, type Prisma } from '@prisma/client';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import { MODIFIER_GROUP_TREE_INCLUDE } from '../modifier-group-include';
import { collectModifierEntityIds } from '../modifier-translations';

export const MENU_TRANSFER_SOURCE_INCLUDE = {
  branch: { select: { name: true } },
  categories: {
    include: {
      items: {
        include: {
          preparationStation: true,
          media: true,
          modifierGroups: {
            include: {
              modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.MenuInclude;

export type MenuTransferSource = Prisma.MenuGetPayload<{
  include: typeof MENU_TRANSFER_SOURCE_INCLUDE;
}>;

export async function loadMenuTransferSource(
  prisma: PrismaService,
  menuId: string,
): Promise<MenuTransferSource> {
  const menu = await prisma.menu.findUnique({
    where: { id: menuId },
    include: MENU_TRANSFER_SOURCE_INCLUDE,
  });

  if (!menu) {
    throw new NotFoundException({
      message: 'La carta indicada no existe.',
      code: 'MENU_NOT_FOUND',
    });
  }

  return menu;
}

export function loadMenuTransferTranslations(
  prisma: PrismaService,
  menu: MenuTransferSource,
) {
  const modifierIds = collectModifierEntityIds(
    menu.categories.flatMap((category) =>
      category.items.flatMap((item) =>
        item.modifierGroups.map((link) => link.modifierGroup),
      ),
    ),
  );

  return prisma.translation.findMany({
    where: {
      OR: [
        {
          entityType: TranslationEntityType.MENU_CATEGORY,
          entityId: { in: menu.categories.map((category) => category.id) },
        },
        {
          entityType: TranslationEntityType.MENU_ITEM,
          entityId: {
            in: menu.categories.flatMap((category) =>
              category.items.map((item) => item.id),
            ),
          },
        },
        ...(modifierIds.length === 0
          ? []
          : [
              {
                entityType: {
                  in: [
                    TranslationEntityType.MODIFIER_GROUP,
                    TranslationEntityType.MODIFIER_OPTION,
                  ],
                },
                entityId: { in: modifierIds },
              },
            ]),
      ],
    },
  });
}
