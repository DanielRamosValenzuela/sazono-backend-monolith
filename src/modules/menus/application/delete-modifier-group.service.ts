import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { DeleteModifierGroupQueryDto } from '../presentation/http/dto/menus.dto';
import { removeStoredMedia } from './menu-media-storage';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { collectModifierEntityIds } from './modifier-translations';

const USAGE_NAMES_LIMIT = 5;

type OptionNode = {
  id: string;
  imageUrl: string | null;
  childGroups?: { options: OptionNode[] }[];
};

export function collectOptionImageUrls(
  groups: { options: OptionNode[] }[],
): string[] {
  return groups.flatMap((group) =>
    group.options.flatMap((option) => [
      ...(option.imageUrl ? [option.imageUrl] : []),
      ...collectOptionImageUrls(option.childGroups ?? []),
    ]),
  );
}

@Injectable()
export class DeleteModifierGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    modifierGroupId: string,
    query: DeleteModifierGroupQueryDto,
  ): Promise<void> {
    const group = await this.prisma.modifierGroup.findUnique({
      where: { id: modifierGroupId },
      include: {
        ...MODIFIER_GROUP_TREE_INCLUDE,
        menuItems: {
          select: {
            menuItem: {
              select: {
                name: true,
                menuCategory: {
                  select: { menu: { select: { status: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!group) {
      throw new NotFoundException({
        message: 'El grupo de modificadores indicado no existe.',
        code: 'MODIFIER_GROUP_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(authUser, group.branchId, [
      Role.ADMIN,
    ]);

    if (group.menuItems.length > 0) {
      const inPublishedMenu = group.menuItems.some(
        (link) =>
          link.menuItem.menuCategory.menu.status === MenuStatus.PUBLISHED,
      );

      if (inPublishedMenu || query.detach !== 'true') {
        throw new ConflictException({
          message: inPublishedMenu
            ? `El grupo se usa en ${group.menuItems.length} producto(s), incluida la carta publicada. Quítalo de esos productos en una carta nueva y publícala antes de eliminarlo.`
            : `El grupo está asociado a ${group.menuItems.length} producto(s). Confirma para quitarlo de ellos y eliminarlo.`,
          code: 'MODIFIER_GROUP_IN_USE',
          count: group.menuItems.length,
          items: group.menuItems
            .slice(0, USAGE_NAMES_LIMIT)
            .map((link) => link.menuItem.name),
          inPublishedMenu,
        });
      }
    }

    await this.prisma.$transaction([
      this.prisma.translation.deleteMany({
        where: { entityId: { in: collectModifierEntityIds([group]) } },
      }),
      this.prisma.modifierGroup.deleteMany({ where: { id: modifierGroupId } }),
    ]);

    await removeStoredMedia(
      this.supabaseService,
      collectOptionImageUrls([group]),
    );
  }
}
