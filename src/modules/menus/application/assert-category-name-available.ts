import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';

export async function assertCategoryNameAvailable(
  prisma: PrismaService,
  menuId: string,
  parentId: string | null,
  name: string,
  excludeCategoryId?: string,
): Promise<void> {
  const duplicate = await prisma.menuCategory.findFirst({
    where: {
      menuId,
      parentId,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeCategoryId ? { id: { not: excludeCategoryId } } : {}),
    },
    select: { id: true },
  });

  if (duplicate) {
    throw new ConflictException({
      message:
        'Ya existe una categoría con ese nombre en este nivel de la carta.',
      code: 'CATEGORY_NAME_DUPLICATE',
    });
  }
}
