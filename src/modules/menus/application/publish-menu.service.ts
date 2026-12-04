import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { acquireMenuLock } from './acquire-menu-lock';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  collectPublishIssues,
  type MenuPublishCheck,
} from './menu-publish-check';
import { collectModifierWarnings, mapMenuDetail } from './menu-mapper';
import { diffMenuPrices } from './menu-publish-diff';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PublishMenuResponseDto } from '../presentation/http/dto/menus.dto';

const PUBLISH_CONFLICT_MESSAGE =
  'Otra carta se publicó al mismo tiempo o esta carta ya no es un borrador. Recarga e intenta de nuevo.';

const publishConflict = () =>
  new ConflictException({
    code: 'MENU_PUBLISH_CONFLICT',
    message: PUBLISH_CONFLICT_MESSAGE,
  });

@Injectable()
export class PublishMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async check(authUser: JwtPayload, menuId: string): Promise<MenuPublishCheck> {
    const { menu } = await this.loadDraft(authUser, menuId);

    return collectPublishIssues(menu.categories);
  }

  async execute(
    authUser: JwtPayload,
    menuId: string,
  ): Promise<PublishMenuResponseDto> {
    const { menu, context } = await this.loadDraft(authUser, menuId);
    const { errors } = collectPublishIssues(menu.categories);

    if (errors.length > 0) {
      throw new BadRequestException({
        message: errors.map((issue) => issue.message).join(' '),
        code: 'MENU_NOT_PUBLISHABLE',
        details: errors,
      });
    }

    const publishedAt = new Date();

    await this.prisma
      .$transaction(async (tx) => {
        await acquireMenuLock(tx, `menu-publish:${menu.branchId}`);

        const previousItems = await tx.menuItem.findMany({
          where: {
            menuCategory: {
              menu: {
                branchId: menu.branchId,
                status: MenuStatus.PUBLISHED,
                id: { not: menu.id },
              },
            },
          },
          select: {
            name: true,
            price: true,
            menuCategory: { select: { name: true } },
          },
          relationLoadStrategy: 'join',
        });
        const diff = diffMenuPrices(
          previousItems.map((previous) => ({
            categoryName: previous.menuCategory.name,
            name: previous.name,
            price: previous.price,
          })),
          menu.categories.flatMap((category) =>
            category.items.map((next) => ({
              categoryName: category.name,
              name: next.name,
              price: next.price,
            })),
          ),
        );

        await tx.menu.updateMany({
          where: {
            branchId: menu.branchId,
            status: MenuStatus.PUBLISHED,
            id: {
              not: menu.id,
            },
          },
          data: {
            status: MenuStatus.ARCHIVED,
          },
        });

        const { count } = await tx.menu.updateMany({
          where: {
            id: menu.id,
            status: MenuStatus.DRAFT,
          },
          data: {
            status: MenuStatus.PUBLISHED,
            publishedAt,
          },
        });

        if (count === 0) {
          throw publishConflict();
        }

        await tx.branchSettings.update({
          where: {
            branchId: menu.branchId,
          },
          data: {
            defaultMenuId: menu.id,
          },
        });

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: menu.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'MENU_PUBLISHED',
          entityType: 'Menu',
          entityId: menu.id,
          before: { status: menu.status, name: menu.name },
          after: {
            status: MenuStatus.PUBLISHED,
            version: menu.version,
            ...diff,
          },
        });
      })
      .catch((error: unknown) => {
        throw error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
          ? publishConflict()
          : error;
      });

    const publishedMenu = await this.prisma.menu.findUniqueOrThrow({
      where: {
        id: menu.id,
      },
      include: {
        categories: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: {
            items: {
              orderBy: [{ name: 'asc' }],
              include: {
                preparationStation: true,
                media: {
                  orderBy: {
                    sortOrder: 'asc',
                  },
                },
                modifierGroups: {
                  orderBy: { sortOrder: 'asc' },
                  include: {
                    modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
                  },
                },
              },
            },
          },
        },
      },
    });

    const warnings = collectModifierWarnings(
      publishedMenu.categories.flatMap((category) =>
        category.items.flatMap((item) =>
          item.modifierGroups.map((link) => link.modifierGroup),
        ),
      ),
    );

    return { ...mapMenuDetail(publishedMenu, true), warnings };
  }

  private async loadDraft(authUser: JwtPayload, menuId: string) {
    const menu = await this.prisma.menu.findUnique({
      where: {
        id: menuId,
      },
      include: {
        categories: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: {
            items: {
              orderBy: [{ name: 'asc' }],
              include: {
                preparationStation: true,
                modifierGroups: {
                  orderBy: { sortOrder: 'asc' },
                  include: {
                    modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
                  },
                },
              },
            },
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

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      menu.branchId,
      [Role.ADMIN],
    );

    if (menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se puede publicar una carta en estado DRAFT.',
      );
    }

    return { menu, context };
  }
}
