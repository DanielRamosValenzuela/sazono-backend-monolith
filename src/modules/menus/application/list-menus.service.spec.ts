import { ForbiddenException } from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListMenusService } from './list-menus.service';

const authUser = { profileId: 'staff-1' } as JwtPayload;

const menu = (
  id: string,
  version: number,
  categories: Array<{ _count: { items: number } }>,
) => ({
  id,
  branchId: 'branch-1',
  name: `Carta ${version}`,
  status: MenuStatus.DRAFT,
  version,
  defaultLanguage: 'es',
  publishedAt: null,
  categories,
});

describe('ListMenusService', () => {
  it('derives category and item counts from per-category counts without loading item rows', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([
        menu('menu-2', 2, [{ _count: { items: 3 } }, { _count: { items: 4 } }]),
        menu('menu-1', 1, []),
      ]);
    const service = new ListMenusService(
      {
        menu: { findMany },
        branchSettings: {
          findUnique: jest.fn().mockResolvedValue({ defaultMenuId: 'menu-2' }),
        },
      } as unknown as PrismaService,
      {
        ensureAccess: jest.fn().mockResolvedValue({}),
      } as unknown as BranchAccessService,
    );

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(
      result.map((entry) => [
        entry.menuId,
        entry.isDefaultMenu,
        entry.categoryCount,
        entry.itemCount,
      ]),
    ).toEqual([
      ['menu-2', true, 2, 7],
      ['menu-1', false, 0, 0],
    ]);
    expect(findMany.mock.calls[0][0].include).toEqual({
      categories: { select: { _count: { select: { items: true } } } },
    });
  });

  it('checks access for ADMIN and WAITER before reading', async () => {
    const findMany = jest.fn();
    const ensureAccess = jest.fn().mockRejectedValue(new ForbiddenException());
    const service = new ListMenusService(
      {
        menu: { findMany },
        branchSettings: { findUnique: jest.fn() },
      } as unknown as PrismaService,
      { ensureAccess } as unknown as BranchAccessService,
    );

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).rejects.toThrow(ForbiddenException);
    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.WAITER,
    ]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
