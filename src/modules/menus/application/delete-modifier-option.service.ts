import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import { effectiveMin } from '../domain/modifier-tree';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { collectOptionImagePaths } from './delete-modifier-group.service';
import {
  modifierOptionImagePath,
  removeMenuMediaObjects,
} from './menu-media-storage';
import {
  MODIFIER_GROUP_ANCESTRY_INCLUDE,
  MODIFIER_GROUP_TREE_INCLUDE,
} from './modifier-group-include';

type AncestorNode = {
  id: string;
  parentOption?: { modifierGroup: AncestorNode } | null;
};

const rootGroupId = (group: AncestorNode): string =>
  group.parentOption ? rootGroupId(group.parentOption.modifierGroup) : group.id;

@Injectable()
export class DeleteModifierOptionService {
  private readonly logger = new Logger(DeleteModifierOptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(authUser: JwtPayload, modifierOptionId: string): Promise<void> {
    const option = await this.prisma.modifierOption.findUnique({
      where: { id: modifierOptionId },
      include: {
        childGroups: { include: MODIFIER_GROUP_TREE_INCLUDE },
        modifierGroup: {
          include: {
            ...MODIFIER_GROUP_ANCESTRY_INCLUDE,
            _count: { select: { options: true } },
          },
        },
      },
    });

    if (!option) {
      throw new BadRequestException(
        'La opcion de modificador indicada no existe.',
      );
    }

    const { modifierGroup: group } = option;

    await this.branchAccessService.ensureAccess(authUser, group.branchId, [
      Role.ADMIN,
    ]);

    if (group._count.options - 1 < effectiveMin(group)) {
      const inPublishedMenu =
        (await this.prisma.menuItemModifierGroup.count({
          where: {
            modifierGroupId: rootGroupId(group),
            menuItem: {
              menuCategory: { menu: { status: MenuStatus.PUBLISHED } },
            },
          },
        })) > 0;

      if (inPublishedMenu) {
        throw new ConflictException({
          message:
            'El grupo es obligatorio en la carta publicada y quedaría sin opciones. Agrega otra opción antes de eliminar esta, o márcala como agotada.',
          code: 'MODIFIER_OPTION_REQUIRED',
        });
      }
    }

    await this.prisma.modifierOption.deleteMany({
      where: { id: modifierOptionId },
    });

    await removeMenuMediaObjects(
      this.supabaseService,
      [
        ...(option.imageUrl ? [modifierOptionImagePath(option.id)] : []),
        ...collectOptionImagePaths(option.childGroups),
      ],
      this.logger,
    );
  }
}
