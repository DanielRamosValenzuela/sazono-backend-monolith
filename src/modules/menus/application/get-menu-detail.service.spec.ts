import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  PreparationStationStatus,
  PreparationStationType,
  Role,
} from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { GetMenuDetailService } from './get-menu-detail.service';

const authUser = { profileId: 'staff-1' } as JwtPayload;

const head = {
  branchId: 'branch-1',
  branch: { settings: { defaultMenuId: 'menu-1' } },
  categories: [{ id: 'category-1', items: [{ id: 'item-1' }] }],
};

const fullMenu = {
  id: 'menu-1',
  branchId: 'branch-1',
  name: 'Carta',
  status: MenuStatus.PUBLISHED,
  version: 4,
  defaultLanguage: 'es',
  publishedAt: new Date('2026-07-07T12:00:00.000Z'),
  categories: [
    {
      id: 'category-1',
      name: 'Fondos',
      sortOrder: 0,
      status: MenuCategoryStatus.ACTIVE,
      parentId: null,
      items: [
        {
          id: 'item-1',
          name: 'Lomo',
          description: null,
          price: { toString: () => '11900' },
          sku: null,
          itemType: 'FOOD',
          isAvailable: true,
          sortOrder: 0,
          media: [],
          preparationStation: {
            id: 'station-1',
            name: 'Cocina',
            stationType: PreparationStationType.KITCHEN,
            status: PreparationStationStatus.ACTIVE,
          },
          modifierGroups: [],
        },
      ],
    },
  ],
};

const setup = (ensureAccess = jest.fn().mockResolvedValue({})) => {
  const menuFindUnique = jest.fn();
  menuFindUnique.mockResolvedValueOnce(head).mockResolvedValueOnce(fullMenu);
  const translationFindMany = jest.fn().mockResolvedValue([
    {
      entityId: 'item-1',
      locale: 'en',
      fieldName: 'name',
      translatedValue: 'Loin',
    },
  ]);
  const service = new GetMenuDetailService(
    {
      menu: { findUnique: menuFindUnique },
      translation: { findMany: translationFindMany },
    } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  return { service, menuFindUnique, translationFindMany, ensureAccess };
};

describe('GetMenuDetailService', () => {
  it('maps the menu with translations and the default flag', async () => {
    const { service, translationFindMany, ensureAccess } = setup();

    const result = await service.execute(authUser, 'menu-1');

    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.WAITER,
    ]);
    expect(result.isDefaultMenu).toBe(true);
    expect(result.categories[0].items[0].translations).toEqual([
      { locale: 'en', name: 'Loin', description: null },
    ]);
    expect(translationFindMany.mock.calls[0][0].where.OR).toEqual([
      { entityType: 'MENU_CATEGORY', entityId: { in: ['category-1'] } },
      { entityType: 'MENU_ITEM', entityId: { in: ['item-1'] } },
    ]);
  });

  it('answers 403 without loading the modifier tree', async () => {
    const { service, menuFindUnique, translationFindMany } = setup(
      jest.fn().mockRejectedValue(new ForbiddenException()),
    );

    await expect(service.execute(authUser, 'menu-1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(menuFindUnique).toHaveBeenCalledTimes(1);
    expect(menuFindUnique.mock.calls[0][0].select).toBeDefined();
    expect(menuFindUnique.mock.calls[0][0].include).toBeUndefined();
    expect(translationFindMany).not.toHaveBeenCalled();
  });

  it('rejects an unknown menu', async () => {
    const { service, menuFindUnique, ensureAccess } = setup();
    menuFindUnique.mockReset();
    menuFindUnique.mockResolvedValueOnce(null);

    await expect(service.execute(authUser, 'menu-1')).rejects.toThrow(
      BadRequestException,
    );
    expect(ensureAccess).not.toHaveBeenCalled();
  });
});
