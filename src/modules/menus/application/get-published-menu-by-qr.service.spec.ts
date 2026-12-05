import { NotFoundException } from '@nestjs/common';
import {
  BranchStatus,
  MenuCategoryStatus,
  MenuStatus,
  PreparationStationStatus,
  PreparationStationType,
  RestaurantStatus,
  TableStatus,
} from '@prisma/client';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetPublishedMenuByQrService } from './get-published-menu-by-qr.service';
import { invalidateQrMenuCache } from './qr-menu-cache';

const createCache = (): CacheStore => {
  const entries = new Map<string, unknown>();

  return {
    get: <T>(key: string) => Promise.resolve(entries.get(key) as T | undefined),
    set: (key: string, value: unknown) => {
      entries.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      entries.delete(key);
      return Promise.resolve();
    },
  };
};

const tableIdentity = { code: 'M01', name: 'Mesa 1' };
const branchIdentity = {
  name: 'Providencia',
  status: BranchStatus.ACTIVE,
  restaurant: { name: 'Sazono Bistro', status: RestaurantStatus.ACTIVE },
};

describe('GetPublishedMenuByQrService nested categories', () => {
  it('hides subcategories whose parent is not active and keeps parentId', async () => {
    const tableFindUnique = jest.fn().mockResolvedValue({
      ...tableIdentity,
      status: TableStatus.AVAILABLE,
      branch: {
        ...branchIdentity,
        settings: {
          defaultMenu: {
            id: 'menu-1',
            status: MenuStatus.PUBLISHED,
            defaultLanguage: 'es',
          },
        },
      },
    });
    const emptyCategory = (id: string, parentId: string | null) => ({
      id,
      name: id,
      sortOrder: 0,
      status: MenuCategoryStatus.ACTIVE,
      parentId,
      items: [],
    });
    const menuFindUniqueOrThrow = jest.fn().mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: null,
      categories: [
        emptyCategory('visible-root', null),
        emptyCategory('visible-child', 'visible-root'),
        emptyCategory('orphan-child', 'hidden-parent'),
      ],
    });
    const service = new GetPublishedMenuByQrService(
      {
        table: { findUnique: tableFindUnique },
        menu: { findUniqueOrThrow: menuFindUniqueOrThrow },
      } as unknown as PrismaService,
      createCache(),
    );

    const result = await service.execute('qr-token');

    expect(
      result.categories.map((c) => [c.menuCategoryId, c.parentId]),
    ).toEqual([
      ['visible-root', null],
      ['visible-child', 'visible-root'],
    ]);
  });
});

describe('GetPublishedMenuByQrService', () => {
  const tableFindUniqueMock = jest.fn();
  const menuFindUniqueOrThrowMock = jest.fn();
  const translationFindManyMock = jest.fn();

  const prisma = {
    table: {
      findUnique: tableFindUniqueMock,
    },
    menu: {
      findUniqueOrThrow: menuFindUniqueOrThrowMock,
    },
    translation: {
      findMany: translationFindManyMock,
    },
  } as unknown as PrismaService;

  let service: GetPublishedMenuByQrService;
  let cache: CacheStore;

  const table = {
    ...tableIdentity,
    status: TableStatus.AVAILABLE,
    branch: {
      ...branchIdentity,
      settings: {
        defaultMenu: {
          id: 'menu-1',
          status: MenuStatus.PUBLISHED,
          defaultLanguage: 'es',
        },
      },
    },
  };

  const menuFixture = {
    id: 'menu-1',
    branchId: 'branch-1',
    name: 'Carta principal',
    status: MenuStatus.PUBLISHED,
    version: 1,
    defaultLanguage: 'es',
    publishedAt: new Date('2026-07-01T00:00:00.000Z'),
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
            description: 'Con papas fritas.',
            price: { toString: () => '11900' },
            sku: null,
            itemType: 'FOOD',
            isAvailable: true,
            dietaryTags: ['VEGAN', 'SPICY'],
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

  beforeEach(() => {
    jest.clearAllMocks();
    cache = createCache();
    service = new GetPublishedMenuByQrService(prisma, cache);
    tableFindUniqueMock.mockResolvedValue(table);
    menuFindUniqueOrThrowMock.mockResolvedValue(menuFixture);
  });

  it('returns the original content when no locale is requested', async () => {
    const result = await service.execute('qr-token');

    expect(result.categories[0].name).toBe('Fondos');
    expect(result.categories[0].items[0].name).toBe('Lomo saltado');
    expect(translationFindManyMock).not.toHaveBeenCalled();
  });

  it('exposes the table, restaurant and branch names for the diner header', async () => {
    const result = await service.execute('qr-token');

    expect(result.table).toEqual({ code: 'M01', name: 'Mesa 1' });
    expect(result.restaurantName).toBe('Sazono Bistro');
    expect(result.branchName).toBe('Providencia');
  });

  it('keeps the table and restaurant names when the menu is translated', async () => {
    translationFindManyMock.mockResolvedValue([]);

    const result = await service.execute('qr-token', 'en');

    expect(result.table).toEqual({ code: 'M01', name: 'Mesa 1' });
    expect(result.restaurantName).toBe('Sazono Bistro');
  });

  it('only loads available items whose preparation station is active', async () => {
    await service.execute('qr-token');

    const args = menuFindUniqueOrThrowMock.mock.calls[0][0] as {
      include: {
        categories: {
          include: { items: { where: Record<string, unknown> } };
        };
      };
    };

    expect(args.include.categories.include.items.where).toEqual({
      isAvailable: true,
      preparationStation: { status: 'ACTIVE' },
    });
  });

  it('does not load the preparation station and exposes only the public allow-list', async () => {
    const result = await service.execute('qr-token');

    const args = menuFindUniqueOrThrowMock.mock.calls[0][0] as {
      include: {
        categories: {
          include: { items: { include: Record<string, unknown> } };
        };
      };
    };
    expect(args.include.categories.include.items.include).not.toHaveProperty(
      'preparationStation',
    );

    expect(Object.keys(result).sort()).toEqual([
      'branchName',
      'categories',
      'defaultLanguage',
      'menuId',
      'name',
      'qrOrderingEnabled',
      'restaurantName',
      'table',
    ]);
    expect(Object.keys(result.categories[0]).sort()).toEqual([
      'items',
      'menuCategoryId',
      'name',
      'parentId',
      'sortOrder',
      'status',
    ]);
    expect(Object.keys(result.categories[0].items[0]).sort()).toEqual([
      'description',
      'dietaryTags',
      'imageUrl',
      'isAvailable',
      'itemType',
      'menuItemId',
      'modifierGroups',
      'name',
      'price',
      'sortOrder',
    ]);
  });

  it('exposes the dietary tags of each item', async () => {
    const result = await service.execute('qr-token');

    expect(result.categories[0].items[0].dietaryTags).toEqual([
      'VEGAN',
      'SPICY',
    ]);
  });

  it('skips the translations query when the requested locale matches the default language', async () => {
    const result = await service.execute('qr-token', 'es');

    expect(result.categories[0].name).toBe('Fondos');
    expect(translationFindManyMock).not.toHaveBeenCalled();
  });

  it('substitutes name and description when a translation exists for the requested locale', async () => {
    translationFindManyMock.mockResolvedValue([
      {
        entityId: 'category-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Mains',
      },
      {
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Beef stir-fry',
      },
      {
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'description',
        translatedValue: 'With fries.',
      },
    ]);

    const result = await service.execute('qr-token', 'en');

    expect(result.categories[0].name).toBe('Mains');
    expect(result.categories[0].items[0].name).toBe('Beef stir-fry');
    expect(result.categories[0].items[0].description).toBe('With fries.');
  });

  it('falls back to the original content when no translation exists for that locale', async () => {
    translationFindManyMock.mockResolvedValue([]);

    const result = await service.execute('qr-token', 'en');

    expect(result.categories[0].name).toBe('Fondos');
    expect(result.categories[0].items[0].name).toBe('Lomo saltado');
    expect(result.categories[0].items[0].description).toBe('Con papas fritas.');
  });

  it('throws when the qr token does not resolve to an available table', async () => {
    tableFindUniqueMock.mockResolvedValue(null);

    await expect(service.execute('missing-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('GetPublishedMenuByQrService qr ordering flag', () => {
  const build = (qrOrderingEnabled: boolean | undefined) => {
    const tableFindUnique = jest.fn().mockResolvedValue({
      ...tableIdentity,
      status: TableStatus.AVAILABLE,
      branch: {
        ...branchIdentity,
        settings: {
          ...(qrOrderingEnabled === undefined ? {} : { qrOrderingEnabled }),
          defaultMenu: {
            id: 'menu-1',
            status: MenuStatus.PUBLISHED,
            defaultLanguage: 'es',
          },
        },
      },
    });
    const menuFindUniqueOrThrow = jest.fn().mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: MenuStatus.PUBLISHED,
      version: 1,
      defaultLanguage: 'es',
      publishedAt: null,
      categories: [],
    });
    const prisma = {
      table: { findUnique: tableFindUnique },
      menu: { findUniqueOrThrow: menuFindUniqueOrThrow },
    } as unknown as PrismaService;

    return new GetPublishedMenuByQrService(prisma, createCache());
  };

  it('exposes false when the branch disabled QR ordering', async () => {
    const result = await build(false).execute('qr-token');

    expect(result.qrOrderingEnabled).toBe(false);
  });

  it('defaults to true when the setting is absent', async () => {
    const result = await build(undefined).execute('qr-token');

    expect(result.qrOrderingEnabled).toBe(true);
  });

  it('answers the no-published-menu 404 for a branch without a settings row', async () => {
    const prisma = {
      table: {
        findUnique: jest.fn().mockResolvedValue({
          ...tableIdentity,
          isVirtual: false,
          status: TableStatus.AVAILABLE,
          branch: { ...branchIdentity, settings: null },
        }),
      },
    } as unknown as PrismaService;
    const service = new GetPublishedMenuByQrService(prisma, createCache());

    await expect(service.execute('qr-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('GetPublishedMenuByQrService inactive tenants', () => {
  it.each([
    ['an inactive branch', BranchStatus.INACTIVE, RestaurantStatus.ACTIVE],
    ['an inactive restaurant', BranchStatus.ACTIVE, RestaurantStatus.INACTIVE],
  ])(
    'hides the menu of %s as an unavailable QR',
    async (_label, branchStatus, restaurantStatus) => {
      const menuFindUniqueOrThrow = jest.fn();
      const prisma = {
        table: {
          findUnique: jest.fn().mockResolvedValue({
            status: TableStatus.AVAILABLE,
            isVirtual: false,
            branch: {
              status: branchStatus,
              restaurant: { status: restaurantStatus },
              settings: {
                defaultMenu: { id: 'menu-1', status: MenuStatus.PUBLISHED },
              },
            },
          }),
        },
        menu: { findUniqueOrThrow: menuFindUniqueOrThrow },
      } as unknown as PrismaService;

      await expect(
        new GetPublishedMenuByQrService(prisma, createCache()).execute(
          'qr-token',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(menuFindUniqueOrThrow).not.toHaveBeenCalled();
    },
  );
});

describe('GetPublishedMenuByQrService cache and public projection', () => {
  const tableFindUniqueMock = jest.fn();
  const menuFindUniqueOrThrowMock = jest.fn();
  const translationFindManyMock = jest.fn();
  const prisma = {
    table: { findUnique: tableFindUniqueMock },
    menu: { findUniqueOrThrow: menuFindUniqueOrThrowMock },
    translation: { findMany: translationFindManyMock },
  } as unknown as PrismaService;

  const tableRow = (overrides: Record<string, unknown> = {}) => ({
    branchId: 'branch-1',
    isVirtual: false,
    status: TableStatus.AVAILABLE,
    branch: {
      status: BranchStatus.ACTIVE,
      restaurant: { status: RestaurantStatus.ACTIVE },
      settings: {
        qrOrderingEnabled: true,
        defaultMenu: {
          id: 'menu-1',
          status: MenuStatus.PUBLISHED,
          version: 3,
          defaultLanguage: 'es',
        },
      },
    },
    ...overrides,
  });

  const storedMenu = {
    id: 'menu-1',
    branchId: 'branch-1',
    name: 'Carta',
    status: MenuStatus.PUBLISHED,
    version: 3,
    defaultLanguage: 'es',
    publishedAt: null,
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
            name: 'Lomo saltado',
            description: null,
            price: { toString: () => '11900' },
            sku: 'SKU-1',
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

  let service: GetPublishedMenuByQrService;
  let cache: CacheStore;

  beforeEach(() => {
    jest.resetAllMocks();
    cache = createCache();
    service = new GetPublishedMenuByQrService(prisma, cache);
    tableFindUniqueMock.mockResolvedValue(tableRow());
    menuFindUniqueOrThrowMock.mockResolvedValue(storedMenu);
    translationFindManyMock.mockResolvedValue([]);
  });

  it('does not expose sku or the preparation station to diners', async () => {
    const result = await service.execute('qr-token');
    const item = result.categories[0].items[0];

    expect(item).not.toHaveProperty('sku');
    expect(item).not.toHaveProperty('preparationStation');
    expect(item).toMatchObject({
      menuItemId: 'item-1',
      name: 'Lomo saltado',
      price: '11900',
    });
  });

  it('serves the second request from the cache without rebuilding the menu', async () => {
    await service.execute('qr-token');
    await service.execute('qr-token');

    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the menu right after an availability change of the branch and keeps serving the cache for other branches', async () => {
    await service.execute('qr-token');
    await invalidateQrMenuCache(cache, 'branch-2');
    await service.execute('qr-token');

    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(1);

    menuFindUniqueOrThrowMock.mockResolvedValue({
      ...storedMenu,
      categories: [{ ...storedMenu.categories[0], items: [] }],
    });
    await invalidateQrMenuCache(cache, 'branch-1');
    const refreshed = await service.execute('qr-token');

    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(2);
    expect(refreshed.categories[0].items).toEqual([]);

    await service.execute('qr-token');

    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(2);
  });

  it('recomputes qrOrderingEnabled on every request even when the menu is cached', async () => {
    await expect(service.execute('qr-token')).resolves.toMatchObject({
      qrOrderingEnabled: true,
    });

    tableFindUniqueMock.mockResolvedValue(
      tableRow({
        branch: {
          status: BranchStatus.ACTIVE,
          restaurant: { status: RestaurantStatus.ACTIVE },
          settings: {
            qrOrderingEnabled: false,
            defaultMenu: {
              id: 'menu-1',
              status: MenuStatus.PUBLISHED,
              version: 3,
              defaultLanguage: 'es',
            },
          },
        },
      }),
    );

    await expect(service.execute('qr-token')).resolves.toMatchObject({
      qrOrderingEnabled: false,
    });
    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(1);
  });

  it('keeps answering 404 for disabled tables and unpublished menus even with a warm cache', async () => {
    await service.execute('qr-token');

    tableFindUniqueMock.mockResolvedValue(
      tableRow({ status: TableStatus.DISABLED }),
    );
    await expect(service.execute('qr-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    tableFindUniqueMock.mockResolvedValue(tableRow({ isVirtual: true }));
    await expect(service.execute('qr-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    tableFindUniqueMock.mockResolvedValue(
      tableRow({
        branch: {
          status: BranchStatus.ACTIVE,
          restaurant: { status: RestaurantStatus.ACTIVE },
          settings: { defaultMenu: null },
        },
      }),
    );
    await expect(service.execute('qr-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('caches each supported locale separately and falls back to the default for anything else', async () => {
    await service.execute('qr-token', 'en');
    await service.execute('qr-token', 'en');
    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(1);
    expect(translationFindManyMock).toHaveBeenCalledTimes(1);

    await service.execute('qr-token');
    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(2);

    await service.execute('qr-token', 'not-a-locale<script>');
    await service.execute('qr-token', 'ES');
    await service.execute('qr-token', 'es');
    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(2);
    expect(translationFindManyMock).toHaveBeenCalledTimes(1);
  });

  it('uses a different cache entry when the default menu changes', async () => {
    await service.execute('qr-token');

    tableFindUniqueMock.mockResolvedValue(
      tableRow({
        branch: {
          status: BranchStatus.ACTIVE,
          restaurant: { status: RestaurantStatus.ACTIVE },
          settings: {
            qrOrderingEnabled: true,
            defaultMenu: {
              id: 'menu-2',
              status: MenuStatus.PUBLISHED,
              version: 1,
              defaultLanguage: 'es',
            },
          },
        },
      }),
    );
    await service.execute('qr-token');

    expect(menuFindUniqueOrThrowMock).toHaveBeenCalledTimes(2);
    expect(menuFindUniqueOrThrowMock.mock.calls[1][0]).toMatchObject({
      where: { id: 'menu-2' },
    });
  });
});

describe('GetPublishedMenuByQrService locale and modifier translations', () => {
  const tableFindUnique = jest.fn();
  const menuFindUniqueOrThrow = jest.fn();
  const translationFindMany = jest.fn();
  const prisma = {
    table: { findUnique: tableFindUnique },
    menu: { findUniqueOrThrow: menuFindUniqueOrThrow },
    translation: { findMany: translationFindMany },
  } as unknown as PrismaService;

  const tableWith = (defaultLanguage: string) => ({
    ...tableIdentity,
    isVirtual: false,
    branchId: 'branch-1',
    status: TableStatus.AVAILABLE,
    branch: {
      ...branchIdentity,
      settings: {
        defaultMenu: {
          id: 'menu-1',
          status: MenuStatus.PUBLISHED,
          version: 1,
          defaultLanguage,
        },
      },
    },
  });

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
        childGroups: [
          {
            id: 'g-2',
            branchId: 'branch-1',
            parentOptionId: 'o-1',
            name: 'Salsa',
            selectionType: 'ONE',
            minSelect: 0,
            maxSelect: 1,
            isRequired: false,
            sortOrder: 0,
            options: [
              {
                id: 'o-2',
                name: 'Pimienta',
                priceDelta: { toString: () => '0' },
                isAvailable: true,
                sortOrder: 0,
                imageUrl: null,
                childGroups: [],
              },
            ],
          },
        ],
      },
    ],
  };

  const menu = (defaultLanguage: string) => ({
    id: 'menu-1',
    branchId: 'branch-1',
    name: 'Carta',
    status: MenuStatus.PUBLISHED,
    version: 1,
    defaultLanguage,
    publishedAt: null,
    categories: [
      {
        id: 'cat-1',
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
            itemType: 'FOOD',
            isAvailable: true,
            dietaryTags: [],
            sortOrder: 0,
            media: [],
            modifierGroups: [{ sortOrder: 0, modifierGroup }],
          },
        ],
      },
    ],
  });

  const row = (entityId: string, locale: string, translatedValue: string) => ({
    entityId,
    locale,
    fieldName: 'name',
    translatedValue,
  });

  let service: GetPublishedMenuByQrService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetPublishedMenuByQrService(prisma, createCache());
    tableFindUnique.mockResolvedValue(tableWith('es'));
    menuFindUniqueOrThrow.mockResolvedValue(menu('es'));
    translationFindMany.mockResolvedValue([
      row('g-1', 'en', 'Doneness'),
      row('o-1', 'en', 'Medium rare'),
      row('g-2', 'en', 'Sauce'),
    ]);
  });

  it.each(['EN', 'en-US', ' en ', 'en_us'])(
    'treats %p as en and shares the cache entry',
    async (locale) => {
      const first = await service.execute('qr-token', locale);
      await service.execute('qr-token', 'en');

      expect(first.categories[0].items[0].modifierGroups[0].name).toBe(
        'Doneness',
      );
      expect(translationFindMany).toHaveBeenCalledTimes(1);
      expect(translationFindMany.mock.calls[0][0].where.locale).toBe('en');
    },
  );

  it('translates groups, options and sub-groups and queries their ids without entityType', async () => {
    const result = await service.execute('qr-token', 'en');
    const [group] = result.categories[0].items[0].modifierGroups;

    expect(group.name).toBe('Doneness');
    expect(group.options[0].name).toBe('Medium rare');
    expect(group.options[0].childGroups[0].name).toBe('Sauce');
    expect(group.options[0].childGroups[0].options[0].name).toBe('Pimienta');
    expect(JSON.stringify(result)).not.toContain('translations');
    expect(translationFindMany.mock.calls[0][0].where.OR).toContainEqual({
      entityId: { in: ['g-1', 'o-1', 'g-2', 'o-2'] },
    });
  });

  it('does not query translations for es-CL on a Spanish menu', async () => {
    const result = await service.execute('qr-token', 'es-CL');

    expect(result.categories[0].items[0].modifierGroups[0].name).toBe(
      'Término',
    );
    expect(translationFindMany).not.toHaveBeenCalled();
  });

  it.each([['fr'], ['<script>'], ['e'.repeat(20)], [['en', 'es']], [{}], [5]])(
    'falls back to the original menu for %p without querying or failing',
    async (locale) => {
      const result = await service.execute('qr-token', locale);

      expect(result.categories[0].items[0].modifierGroups[0].name).toBe(
        'Término',
      );
      expect(translationFindMany).not.toHaveBeenCalled();
    },
  );

  it('translates to Spanish when the menu language is English', async () => {
    tableFindUnique.mockResolvedValue(tableWith('en'));
    menuFindUniqueOrThrow.mockResolvedValue(menu('en'));
    translationFindMany.mockResolvedValue([row('g-1', 'es', 'Cocción')]);

    const result = await service.execute('qr-token', 'es');

    expect(result.categories[0].items[0].modifierGroups[0].name).toBe(
      'Cocción',
    );
  });

  it('keeps the original name when the translation is missing', async () => {
    translationFindMany.mockResolvedValue([row('g-1', 'en', 'Doneness')]);

    const result = await service.execute('qr-token', 'en');
    const [group] = result.categories[0].items[0].modifierGroups;

    expect(group.options[0].name).toBe('Jugoso');
  });
});
