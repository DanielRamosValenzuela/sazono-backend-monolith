import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  Prisma,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PublishMenuService } from './publish-menu.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

type TransactionClient = {
  $executeRaw: jest.Mock;
  menuItem: { findMany: jest.Mock };
  menu: {
    updateMany: jest.Mock<Promise<unknown>, [unknown]>;
  };
  branchSettings: {
    update: jest.Mock<Promise<unknown>, [unknown]>;
  };
};

describe('PublishMenuService', () => {
  const findUniqueMock = jest.fn();
  const findUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const findPreviousItemsMock = jest.fn();
  const prisma = {
    menu: {
      findUnique: findUniqueMock,
      findUniqueOrThrow: findUniqueOrThrowMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  let service: PublishMenuService;

  beforeEach(() => {
    jest.clearAllMocks();
    findPreviousItemsMock.mockResolvedValue([]);
    service = new PublishMenuService(prisma, branchAccessService, auditService);
  });

  it('publishes a draft menu and marks it as default for the branch', async () => {
    findPreviousItemsMock.mockResolvedValue([
      {
        name: 'Lomo saltado',
        price: new Prisma.Decimal('10900.00'),
        menuCategory: { name: 'Fondos' },
      },
      {
        name: 'Flan',
        price: new Prisma.Decimal('3000.00'),
        menuCategory: { name: 'Postres' },
      },
    ]);
    findUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta principal',
      status: MenuStatus.DRAFT,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: null,
      categories: [
        {
          id: 'category-1',
          name: 'Fondos',
          sortOrder: 0,
          status: MenuCategoryStatus.ACTIVE,
          items: [
            {
              id: 'item-1',
              name: 'Lomo saltado',
              description: null,
              price: {
                toString: () => '11900',
              },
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
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });

    const updateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 1 });
    const updateBranchSettingsMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({});
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta principal',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: new Date('2026-07-07T12:00:00.000Z'),
      categories: [
        {
          id: 'category-1',
          name: 'Fondos',
          sortOrder: 0,
          status: MenuCategoryStatus.ACTIVE,
          items: [
            {
              id: 'item-1',
              name: 'Lomo saltado',
              description: null,
              price: {
                toString: () => '11900',
              },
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
    });

    transactionMock.mockImplementation(
      (callback: (transactionClient: TransactionClient) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          menuItem: { findMany: findPreviousItemsMock },
          menu: {
            updateMany: updateManyMock,
          },
          branchSettings: {
            update: updateBranchSettingsMock,
          },
        }),
    );

    const result = await service.execute(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      },
      'menu-1',
    );

    expect(result.status).toBe(MenuStatus.PUBLISHED);
    expect(result.isDefaultMenu).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(updateBranchSettingsMock).toHaveBeenCalled();
    expect(updateManyMock).toHaveBeenNthCalledWith(1, {
      where: {
        branchId: 'branch-1',
        status: MenuStatus.PUBLISHED,
        id: { not: 'menu-1' },
      },
      data: { status: MenuStatus.ARCHIVED },
    });
    expect(updateManyMock).toHaveBeenNthCalledWith(2, {
      where: { id: 'menu-1', status: MenuStatus.DRAFT },
      data: {
        status: MenuStatus.PUBLISHED,
        publishedAt: expect.any(Date) as Date,
      },
    });
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'ADMIN',
      action: 'MENU_PUBLISHED',
      entityType: 'Menu',
      entityId: 'menu-1',
      before: { status: MenuStatus.DRAFT, name: 'Carta principal' },
      after: {
        status: MenuStatus.PUBLISHED,
        version: 1,
        priceChangesCount: 1,
        priceChanges: [
          { name: 'Fondos / Lomo saltado', from: '10900', to: '11900' },
        ],
        itemsAdded: 0,
        itemsRemoved: 1,
      },
    });
    expect(findPreviousItemsMock).toHaveBeenCalledTimes(1);
    expect(findPreviousItemsMock).toHaveBeenCalledWith({
      where: {
        menuCategory: {
          menu: {
            branchId: 'branch-1',
            status: MenuStatus.PUBLISHED,
            id: { not: 'menu-1' },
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
  });

  it('publishes a menu whose parent category only has subcategories with items', async () => {
    const station = {
      id: 'station-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    };
    const item = {
      id: 'item-1',
      name: 'Latte',
      description: null,
      price: { toString: () => '3500' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: true,
      sortOrder: 0,
      media: [],
      preparationStation: station,
      modifierGroups: [],
    };
    const categories = [
      {
        id: 'cafe',
        name: 'Cafe',
        sortOrder: 0,
        status: MenuCategoryStatus.ACTIVE,
        parentId: null,
        items: [],
      },
      {
        id: 'calientes',
        name: 'Bebidas Calientes',
        sortOrder: 1,
        status: MenuCategoryStatus.ACTIVE,
        parentId: 'cafe',
        items: [item],
      },
    ];

    findUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories,
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: new Date('2026-07-07T12:00:00.000Z'),
      categories,
    });
    transactionMock.mockImplementation(
      (callback: (transactionClient: TransactionClient) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          menuItem: { findMany: findPreviousItemsMock },
          menu: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          branchSettings: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    const result = await service.execute(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      },
      'menu-1',
    );

    expect(result.status).toBe(MenuStatus.PUBLISHED);
    expect(
      result.categories.map((c) => [c.menuCategoryId, c.parentId]),
    ).toEqual([
      ['cafe', null],
      ['calientes', 'cafe'],
    ]);
  });

  it('returns advisory warnings for options whose required sub-group is unavailable', async () => {
    const opt = (id: string, isAvailable: boolean, childGroups: unknown[]) => ({
      id,
      name: id,
      priceDelta: { toString: () => '0' },
      isAvailable,
      sortOrder: 0,
      imageUrl: null,
      childGroups,
    });
    const grp = (id: string, options: unknown[], isRequired: boolean) => ({
      id,
      branchId: 'branch-1',
      name: id,
      selectionType: 'ONE',
      minSelect: 0,
      maxSelect: 1,
      isRequired,
      sortOrder: 0,
      options,
    });
    const categories = [
      {
        id: 'c1',
        name: 'Fondos',
        sortOrder: 0,
        status: MenuCategoryStatus.ACTIVE,
        parentId: null,
        items: [
          {
            id: 'item-1',
            name: 'Hamburguesa',
            description: null,
            price: { toString: () => '8000' },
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
            modifierGroups: [
              {
                sortOrder: 0,
                modifierGroup: grp(
                  'acomp',
                  [
                    opt('Papas', true, [
                      grp('Tipo', [opt('Fritas', false, [])], true),
                    ]),
                  ],
                  false,
                ),
              },
            ],
          },
        ],
      },
    ];

    findUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories,
    });
    ensureAccessMock.mockResolvedValue({});
    findUniqueOrThrowMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: new Date('2026-07-07T12:00:00.000Z'),
      categories,
    });
    transactionMock.mockImplementation(
      (callback: (transactionClient: TransactionClient) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          menuItem: { findMany: findPreviousItemsMock },
          menu: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          branchSettings: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    const result = await service.execute(
      {
        sub: 'auth-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      },
      'menu-1',
    );

    expect(result.warnings).toEqual([
      {
        code: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE',
        optionName: 'Papas',
        groupName: 'Tipo',
      },
    ]);
  });

  it('rejects publishing a menu without active categories with items', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [
        {
          id: 'category-1',
          status: MenuCategoryStatus.HIDDEN,
          items: [],
        },
      ],
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });

    await expect(
      service.execute(
        {
          sub: 'auth-1',
          profileType: LoginProfileType.STAFF,
          profileId: 'staff-1',
          restaurantId: 'restaurant-1',
        },
        'menu-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('concurrent publishes', () => {
    const authUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
    };
    const draft = {
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [
        {
          id: 'category-1',
          name: 'Fondos',
          status: MenuCategoryStatus.ACTIVE,
          parentId: null,
          items: [
            {
              id: 'item-1',
              name: 'Lomo saltado',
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
    const calls: string[] = [];

    beforeEach(() => {
      calls.length = 0;
      ensureAccessMock.mockResolvedValue({});
      findUniqueMock.mockResolvedValue(draft);
    });

    it('takes the branch publish lock before archiving or publishing', async () => {
      findUniqueOrThrowMock.mockResolvedValue({
        ...draft,
        status: MenuStatus.PUBLISHED,
      });
      const updateManyMock = jest.fn().mockImplementation(() => {
        calls.push('updateMany');
        return Promise.resolve({ count: 1 });
      });
      transactionMock.mockImplementation(
        (callback: (transactionClient: unknown) => Promise<unknown>) =>
          callback({
            $executeRaw: jest.fn().mockImplementation(() => {
              calls.push('lock');
              return Promise.resolve(1);
            }),
            menuItem: {
              findMany: jest.fn().mockImplementation(() => {
                calls.push('previousItems');
                return Promise.resolve([]);
              }),
            },
            menu: {
              updateMany: updateManyMock,
            },
            branchSettings: { update: jest.fn().mockResolvedValue({}) },
          }),
      );

      await service.execute(authUser, 'menu-1');

      expect(calls).toEqual([
        'lock',
        'previousItems',
        'updateMany',
        'updateMany',
      ]);
    });

    it('answers 409 when the draft was published by someone else meanwhile', async () => {
      const branchSettingsUpdate = jest.fn();
      transactionMock.mockImplementation(
        (callback: (transactionClient: unknown) => Promise<unknown>) =>
          callback({
            $executeRaw: jest.fn().mockResolvedValue(1),
            menuItem: { findMany: findPreviousItemsMock },
            menu: {
              updateMany: jest
                .fn()
                .mockResolvedValueOnce({ count: 0 })
                .mockResolvedValueOnce({ count: 0 }),
            },
            branchSettings: { update: branchSettingsUpdate },
          }),
      );

      await expect(service.execute(authUser, 'menu-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(branchSettingsUpdate).not.toHaveBeenCalled();
    });

    it('maps a unique violation on the one-published-per-branch index to 409', async () => {
      transactionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(service.execute(authUser, 'menu-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('pre-flight check', () => {
    const authUser = {
      sub: 'auth-1',
      profileType: LoginProfileType.STAFF,
      profileId: 'staff-1',
      restaurantId: 'restaurant-1',
    };
    const draftWith = (item: Record<string, unknown>) => ({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [
        {
          id: 'category-1',
          name: 'Fondos',
          status: MenuCategoryStatus.ACTIVE,
          parentId: null,
          items: [
            {
              id: 'item-1',
              name: 'Lomo saltado',
              price: { toString: () => '11900' },
              isAvailable: true,
              preparationStation: { status: PreparationStationStatus.ACTIVE },
              modifierGroups: [],
              ...item,
            },
          ],
        },
      ],
    });

    beforeEach(() => {
      ensureAccessMock.mockResolvedValue({});
    });

    it('refuses to publish when nothing can be ordered and opens no transaction', async () => {
      findUniqueMock.mockResolvedValue(draftWith({ isAvailable: false }));

      const error = await service
        .execute(authUser, 'menu-1')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'MENU_NOT_PUBLISHABLE',
        details: [{ code: 'NO_ORDERABLE_ITEMS' }],
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('refuses to publish an item with a negative or fractional price', async () => {
      findUniqueMock.mockResolvedValue(
        draftWith({ price: { toString: () => '-5' } }),
      );

      await expect(service.execute(authUser, 'menu-1')).rejects.toMatchObject({
        response: {
          details: expect.arrayContaining([
            expect.objectContaining({
              code: 'ITEM_PRICE_INVALID',
              itemName: 'Lomo saltado',
            }),
          ]),
        },
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('check returns errors and warnings without publishing', async () => {
      findUniqueMock.mockResolvedValue(
        draftWith({
          price: { toString: () => '0' },
          preparationStation: { status: PreparationStationStatus.INACTIVE },
        }),
      );

      const result = await service.check(authUser, 'menu-1');

      expect(result.errors.map((issue) => issue.code)).toEqual([
        'NO_ORDERABLE_ITEMS',
      ]);
      expect(result.warnings.map((issue) => issue.code)).toEqual([
        'ITEM_PRICE_ZERO',
        'ITEM_STATION_INACTIVE',
      ]);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('check refuses a menu that is not a draft', async () => {
      findUniqueMock.mockResolvedValue({
        ...draftWith({}),
        status: MenuStatus.PUBLISHED,
      });

      await expect(service.check(authUser, 'menu-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('check checks branch access for ADMIN', async () => {
      findUniqueMock.mockResolvedValue(draftWith({}));

      await service.check(authUser, 'menu-1');

      expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
        'ADMIN',
      ]);
    });
  });
});
