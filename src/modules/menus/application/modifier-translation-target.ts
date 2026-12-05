import { NotFoundException } from '@nestjs/common';
import { Role, TranslationEntityType } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';

export type ModifierTranslationEntityType =
  | typeof TranslationEntityType.MODIFIER_GROUP
  | typeof TranslationEntityType.MODIFIER_OPTION;

export type ModifierTranslationTarget = {
  entityType: ModifierTranslationEntityType;
  entityId: string;
  branchId: string;
};

export async function resolveModifierTranslationTarget(
  prisma: Pick<PrismaService, 'modifierGroup' | 'modifierOption'>,
  branchAccessService: Pick<BranchAccessService, 'ensureAccess'>,
  authUser: JwtPayload,
  entityType: ModifierTranslationEntityType,
  entityId: string,
): Promise<ModifierTranslationTarget> {
  let branchId: string | undefined;

  if (entityType === TranslationEntityType.MODIFIER_GROUP) {
    branchId = (
      await prisma.modifierGroup.findUnique({
        where: { id: entityId },
        select: { id: true, branchId: true },
      })
    )?.branchId;

    if (!branchId) {
      throw new NotFoundException({
        message: 'El grupo de modificadores indicado no existe.',
        code: 'MODIFIER_GROUP_NOT_FOUND',
      });
    }
  } else {
    branchId = (
      await prisma.modifierOption.findUnique({
        where: { id: entityId },
        select: { id: true, modifierGroup: { select: { branchId: true } } },
      })
    )?.modifierGroup.branchId;

    if (!branchId) {
      throw new NotFoundException({
        message: 'La opción de modificador indicada no existe.',
        code: 'MODIFIER_OPTION_NOT_FOUND',
      });
    }
  }

  await branchAccessService.ensureAccess(authUser, branchId, [Role.ADMIN]);

  return { entityType, entityId, branchId };
}
