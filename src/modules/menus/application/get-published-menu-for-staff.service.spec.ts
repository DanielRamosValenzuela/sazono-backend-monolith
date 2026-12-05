import { ForbiddenException, NotFoundException } from '@nestjs/common';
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
import { GetPublishedMenuForStaffService } from './get-published-menu-for-staff.service';
import { ORDER_TAKING_ROLES } from './menu-access-roles';

const authUser = { profileId: 'staff-1' } as JwtPayload;
const query = { branchId: 'branch-1' };

const station = {
  id: 'station-1',
  name: 'Cocina',
  stationType: PreparationStationType.KITCHEN,
  status: PreparationStationStatus.ACTIVE,
};

const item = (id: string, isAvailable: boolean) => ({
  id,
  name: id,
  description: null,
  price: { toString: () => '9000' },
  sku: null,
  itemType: 'FOOD',
  isAvailable,
  sortOrder: 0,
  media: [],
  preparationStation: station,
  modifierGroups: [],
});

const category = (
  id: string,
  parentId: string | null,
  items = [] as never[],
) => ({
  id,
  name: id,
  sortOrder: 0,
  status: MenuCategoryStatus.ACTIVE,
  parentId,
  items,
});

const build = (
  defaultMenu: unknown,
  ensureAccess = jest.fn(),
  translations: unknown[] = [],
) => {
  const findUnique = jest.fn().mockResolvedValue({ defaultMenu });
  const translationFindMany = jest.fn().mockResolvedValue(translations);
  const service = new GetPublishedMenuForStaffService(
    {
      branchSettings: { findUnique },
      translation: { findMany: translationFindMany },
    } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  return { service, findUnique, ensureAccess, translationFindMany };
};

describe('GetPublishedMenuForStaffService', () => {
  it('checks access for every ordering role plus BAR before reading', async () => {
    const { service, ensureAccess } = build({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: null,
      categories: [],
    });

    await service.execute(authUser, query);

    const roles = ensureAccess.mock.calls[0][2] as Role[];
    expect(ensureAccess.mock.calls[0][1]).toBe('branch-1');
    expect(roles).toEqual(expect.arrayContaining([...ORDER_TAKING_ROLES]));
    expect(roles).toContain(Role.BAR);
    expect(roles).toContain(Role.CASHIER);
    expect(roles).toContain(Role.SUPERVISOR);
  });

  it('does not read the menu when access is denied', async () => {
    const { service, findUnique } = build(
      null,
      jest.fn().mockRejectedValue(new ForbiddenException()),
    );

    await expect(service.execute(authUser, query)).rejects.toThrow(
      ForbiddenException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('keeps unavailable items so staff can reactivate them and hides unreachable categories', async () => {
    const { service, findUnique } = build({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 3,
      defaultLanguage: 'es',
      publishedAt: new Date('2026-01-01T00:00:00Z'),
      categories: [
        category('root', null, [
          item('on', true),
          item('off', false),
        ] as never[]),
        category('orphan', 'hidden-parent'),
      ],
    });

    const result = await service.execute(authUser, query);

    expect(result.isDefaultMenu).toBe(true);
    expect(result.categories.map((c) => c.menuCategoryId)).toEqual(['root']);
    expect(
      result.categories[0].items.map((i) => [i.menuItemId, i.isAvailable]),
    ).toEqual([
      ['on', true],
      ['off', false],
    ]);

    const select = findUnique.mock.calls[0][0].select.defaultMenu.include;
    expect(select.categories.where).toEqual({
      status: MenuCategoryStatus.ACTIVE,
    });
    expect(select.categories.include.items.where).toBeUndefined();
  });

  it.each([
    ['no default menu', null],
    [
      'a draft default menu',
      { id: 'menu-1', status: MenuStatus.DRAFT, categories: [] },
    ],
    [
      'an archived default menu',
      { id: 'menu-1', status: MenuStatus.ARCHIVED, categories: [] },
    ],
  ])('answers 404 for %s', async (_label, defaultMenu) => {
    const { service } = build(defaultMenu);

    await expect(service.execute(authUser, query)).rejects.toThrow(
      NotFoundException,
    );
  });

  describe('translations', () => {
    const modifierGroup = {
      id: 'g-1',
      branchId: 'branch-1',
      parentOptionId: null,
      name: 'Término',
      selectionType: 'ONE',
      minSelect: 1,
      maxSelect: 1,
      isRequired: true,
      sortOrder: 0,
      options: [
        {
          id: 'o-1',
          name: 'Jugoso',
          priceDelta: { toString: () => '0' },
          isAvailable: true,
          sortOrder: 0,
          imageUrl: null,
          childGroups: [],
        },
      ],
    };
    const menuWith = (items: unknown[]) => ({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: null,
      categories: [category('cat-1', null, items as never[])],
    });
    const row = (entityId: string, translatedValue: string) => ({
      entityId,
      locale: 'en',
      fieldName: 'name',
      translatedValue,
    });

    it('fills translations of categories, items, groups and options in one extra query', async () => {
      const { service, translationFindMany } = build(
        menuWith([
          {
            ...item('item-1', true),
            modifierGroups: [{ sortOrder: 0, modifierGroup }],
          },
        ]),
        jest.fn(),
        [
          row('cat-1', 'Mains'),
          row('item-1', 'Beef'),
          row('g-1', 'Doneness'),
          row('o-1', 'Medium rare'),
        ],
      );

      const result = await service.execute(authUser, query);
      const [cat] = result.categories;
      const [dish] = cat.items;

      expect(translationFindMany).toHaveBeenCalledTimes(1);
      expect(translationFindMany.mock.calls[0][0].where.OR[2]).toEqual({
        entityId: { in: ['g-1', 'o-1'] },
      });
      expect(cat.translations).toEqual([
        { locale: 'en', name: 'Mains', description: null },
      ]);
      expect(dish.translations[0].name).toBe('Beef');
      expect(dish.modifierGroups[0].translations?.[0].name).toBe('Doneness');
      expect(dish.modifierGroups[0].options[0].translations?.[0].name).toBe(
        'Medium rare',
      );
    });

    it('emits empty arrays when nothing is translated', async () => {
      const { service } = build(
        menuWith([
          {
            ...item('item-1', true),
            modifierGroups: [{ sortOrder: 0, modifierGroup }],
          },
        ]),
      );

      const result = await service.execute(authUser, query);

      expect(
        result.categories[0].items[0].modifierGroups[0].translations,
      ).toEqual([]);
    });

    it('keeps the staff view of options: raw availability and children of unavailable options', async () => {
      const childGroup = { ...modifierGroup, id: 'g-2', options: [] };
      const { service } = build(
        menuWith([
          {
            ...item('item-1', true),
            modifierGroups: [
              {
                sortOrder: 0,
                modifierGroup: {
                  ...modifierGroup,
                  options: [
                    {
                      ...modifierGroup.options[0],
                      isAvailable: false,
                      childGroups: [childGroup],
                    },
                  ],
                },
              },
            ],
          },
        ]),
      );

      const result = await service.execute(authUser, query);
      const option = result.categories[0].items[0].modifierGroups[0].options[0];

      expect(option.isAvailable).toBe(false);
      expect(option.childGroups).toHaveLength(1);
    });

    it('skips the translations query when there is nothing to translate', async () => {
      const { service, translationFindMany } = build({
        ...menuWith([]),
        categories: [],
      });

      await service.execute(authUser, query);

      expect(translationFindMany).not.toHaveBeenCalled();
    });
  });
});
