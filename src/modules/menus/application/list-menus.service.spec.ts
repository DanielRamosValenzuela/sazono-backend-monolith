import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ListMenusService } from './list-menus.service';

describe('ListMenusService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const menuFindManyMock = jest.fn();
  const prisma = {
    branchSettings: {
      findUnique: jest.fn().mockResolvedValue({ defaultMenuId: 'menu-2' }),
    },
    menu: { findMany: menuFindManyMock },
  } as unknown as PrismaService;
  const service = new ListMenusService(prisma, {
    ensureAccess: jest.fn().mockResolvedValue(undefined),
  } as unknown as BranchAccessService);

  const menu = (id: string, version: number, itemCounts: number[]) => ({
    id,
    branchId: 'branch-1',
    name: id,
    status: 'DRAFT',
    version,
    publishedAt: null,
    defaultLanguage: 'es',
    categories: itemCounts.map((items) => ({ _count: { items } })),
  });

  it('reads item counts from the database instead of loading every item', async () => {
    menuFindManyMock.mockResolvedValue([
      menu('menu-2', 2, [2, 3]),
      menu('menu-1', 1, []),
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(result).toMatchObject([
      { menuId: 'menu-2', isDefaultMenu: true, categoryCount: 2, itemCount: 5 },
      {
        menuId: 'menu-1',
        isDefaultMenu: false,
        categoryCount: 0,
        itemCount: 0,
      },
    ]);
    expect(menuFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          categories: { select: { _count: { select: { items: true } } } },
        },
      }),
    );
  });
});
