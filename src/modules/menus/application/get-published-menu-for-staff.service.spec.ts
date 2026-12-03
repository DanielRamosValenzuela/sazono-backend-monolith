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

const build = (defaultMenu: unknown, ensureAccess = jest.fn()) => {
  const findUnique = jest.fn().mockResolvedValue({ defaultMenu });
  const service = new GetPublishedMenuForStaffService(
    { branchSettings: { findUnique } } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  return { service, findUnique, ensureAccess };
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
});
