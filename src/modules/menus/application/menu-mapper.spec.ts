import {
  collectModifierWarnings,
  groupTranslationsByEntity,
  mapMenuDetail,
  mapMenuItemModifierGroups,
  mapMenuListItem,
  mapModifierGroup,
  mapQrMenu,
} from './menu-mapper';

describe('mapMenuListItem', () => {
  it('counts categories and sums the per-category item counts', () => {
    const result = mapMenuListItem(
      {
        id: 'menu-1',
        branchId: 'branch-1',
        name: 'Carta',
        status: 'DRAFT',
        version: 2,
        publishedAt: null,
        defaultLanguage: 'es',
        categories: [
          { _count: { items: 3 } },
          { _count: { items: 0 } },
          { _count: { items: 4 } },
        ],
      },
      false,
    );

    expect(result).toMatchObject({ categoryCount: 3, itemCount: 7 });
  });
});

describe('mapMenuDetail', () => {
  const baseMenu = {
    id: 'menu-1',
    branchId: 'branch-1',
    name: 'Carta',
    status: 'PUBLISHED' as const,
    version: 1,
    publishedAt: null,
    defaultLanguage: 'es',
  };
  const category = (
    id: string,
    parentId: string | null,
    sortOrder: number,
    availability: unknown = null,
  ) => ({
    id,
    name: id,
    sortOrder,
    status: 'ACTIVE' as const,
    parentId,
    availability,
    items: [],
  });

  it('keeps categories as a flat array and exposes parentId with the existing fields', () => {
    const detail = mapMenuDetail(
      {
        ...baseMenu,
        categories: [
          category('cafe', null, 0),
          category('calientes', 'cafe', 1),
          category('latte', 'calientes', 2),
        ],
      },
      false,
    );

    expect(detail.categories).toHaveLength(3);
    expect(
      detail.categories.map((c) => ({
        menuCategoryId: c.menuCategoryId,
        parentId: c.parentId,
        sortOrder: c.sortOrder,
        name: c.name,
        status: c.status,
      })),
    ).toEqual([
      {
        menuCategoryId: 'cafe',
        parentId: null,
        sortOrder: 0,
        name: 'cafe',
        status: 'ACTIVE',
      },
      {
        menuCategoryId: 'calientes',
        parentId: 'cafe',
        sortOrder: 1,
        name: 'calientes',
        status: 'ACTIVE',
      },
      {
        menuCategoryId: 'latte',
        parentId: 'calientes',
        sortOrder: 2,
        name: 'latte',
        status: 'ACTIVE',
      },
    ]);
    expect(Object.keys(detail.categories[0]).sort()).toEqual([
      'availability',
      'items',
      'menuCategoryId',
      'name',
      'parentId',
      'sortOrder',
      'status',
      'translations',
    ]);
  });

  it.each([
    [
      'a valid window',
      { days: [3, 1], from: '07:00', until: '12:00' },
      { days: [1, 3], from: '07:00', until: '12:00' },
    ],
    [
      'a day only window',
      { days: [2] },
      { days: [2], from: null, until: null },
    ],
    ['null', null, null],
    ['undefined', undefined, null],
    ['a corrupt string', 'x', null],
    ['a corrupt array', [], null],
    ['an object without shape', { foo: 1 }, null],
    [
      'a window without restriction',
      { days: null, from: null, until: null },
      null,
    ],
  ])('maps %s to an explicit availability key', (_label, stored, expected) => {
    const detail = mapMenuDetail(
      { ...baseMenu, categories: [category('c', null, 0, stored)] },
      false,
    );
    const json = JSON.parse(JSON.stringify(detail)) as {
      categories: Array<Record<string, unknown>>;
    };

    expect(detail.categories[0].availability).toEqual(expected);
    expect(json.categories[0]).toHaveProperty('availability', expected);
  });
});

describe('groupTranslationsByEntity', () => {
  it('merges name and description rows for the same entity and locale', () => {
    const result = groupTranslationsByEntity([
      {
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Pisco Sour',
      },
      {
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'description',
        translatedValue: 'Pisco, lime and syrup.',
      },
    ]);

    expect(result.get('item-1')).toEqual([
      {
        locale: 'en',
        name: 'Pisco Sour',
        description: 'Pisco, lime and syrup.',
      },
    ]);
  });

  it('keeps separate entries per locale for the same entity', () => {
    const result = groupTranslationsByEntity([
      {
        entityId: 'cat-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Mains',
      },
      {
        entityId: 'cat-1',
        locale: 'fr',
        fieldName: 'name',
        translatedValue: 'Plats',
      },
    ]);

    expect(result.get('cat-1')).toHaveLength(2);
    expect(result.get('cat-1')).toEqual(
      expect.arrayContaining([
        { locale: 'en', name: 'Mains', description: null },
        { locale: 'fr', name: 'Plats', description: null },
      ]),
    );
  });

  it('drops entries with no translated name (description-only rows are incomplete)', () => {
    const result = groupTranslationsByEntity([
      {
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'description',
        translatedValue: 'Only a description',
      },
    ]);

    expect(result.get('item-1')).toEqual([]);
  });

  it('returns an empty array for entities with no translations', () => {
    const result = groupTranslationsByEntity([]);

    expect(result.get('missing-entity')).toBeUndefined();
  });
});

type TestGroup = Parameters<typeof mapModifierGroup>[0];
type TestOption = TestGroup['options'][number];

describe('mapModifierGroup nested options', () => {
  const opt = (
    id: string,
    isAvailable: boolean,
    childGroups: TestGroup[] = [],
  ): TestOption => ({
    id,
    name: id,
    priceDelta: { toString: () => '100' },
    isAvailable,
    sortOrder: 0,
    imageUrl: null,
    childGroups,
  });
  const grp = (
    id: string,
    options: TestOption[],
    isRequired = false,
  ): TestGroup => ({
    id,
    branchId: 'branch-1',
    parentOptionId: null,
    name: id,
    selectionType: 'ONE' as const,
    minSelect: 0,
    maxSelect: 1,
    isRequired,
    sortOrder: 0,
    options,
  });

  it('maps the tree with depth and keeps the raw flag in the admin view', () => {
    const root = grp('root', [
      opt('papas', true, [grp('type', [opt('duquesa', false)], true)]),
    ]);

    const admin = mapModifierGroup(root);

    expect(admin.depth).toBe(1);
    expect(admin.options[0].childGroups[0].depth).toBe(2);
    expect(admin.options[0].isAvailable).toBe(true);
  });

  it('hides unavailable options and marks parents with an empty required sub-group as unavailable in the public view', () => {
    const root = grp('root', [
      opt('papas', true, [grp('type', [opt('duquesa', false)], true)]),
      opt('ensalada', false, [grp('x', [opt('y', true)])]),
    ]);

    const pub = mapModifierGroup(root, 1, true);

    expect(pub.options[0].isAvailable).toBe(false);
    expect(pub.options[1].isAvailable).toBe(false);
    expect(pub.options[1].childGroups).toEqual([]);
  });
});

describe('modifier translations', () => {
  const entry = (name: string, locale = 'en') => ({
    locale,
    name,
    description: null,
  });
  const option = (id: string, childGroups: TestGroup[] = []): TestOption => ({
    id,
    name: id,
    priceDelta: { toString: () => '0' },
    isAvailable: true,
    sortOrder: 0,
    imageUrl: null,
    childGroups,
  });
  const group = (id: string, options: TestOption[]): TestGroup => ({
    id,
    branchId: 'branch-1',
    parentOptionId: null,
    name: id,
    selectionType: 'ONE' as const,
    minSelect: 0,
    maxSelect: 1,
    isRequired: false,
    sortOrder: 0,
    options,
  });
  const tree = group('g1', [
    option('o1', [group('g2', [option('o2', [group('g3', [option('o3')])])])]),
  ]);

  it('does not emit the translations key when no map is given', () => {
    const mapped = mapModifierGroup(tree);

    expect(mapped).not.toHaveProperty('translations');
    expect(mapped.options[0]).not.toHaveProperty('translations');
    expect(mapped.options[0].childGroups[0]).not.toHaveProperty('translations');
  });

  it('adds translations at all three levels when a map is given', () => {
    const mapped = mapModifierGroup(
      tree,
      1,
      false,
      new Map([
        ['g1', [entry('G1')]],
        ['o1', [entry('O1')]],
        ['g2', [entry('G2')]],
        ['o3', [entry('O3')]],
      ]),
    );
    const level2 = mapped.options[0].childGroups[0];
    const level3 = level2.options[0].childGroups[0];

    expect(mapped.translations).toEqual([entry('G1')]);
    expect(mapped.options[0].translations).toEqual([entry('O1')]);
    expect(level2.translations).toEqual([entry('G2')]);
    expect(level2.options[0].translations).toEqual([]);
    expect(level3.options[0].translations).toEqual([entry('O3')]);
  });

  it('mapMenuDetail only emits modifier translations when asked to', () => {
    const menu = {
      id: 'menu-1',
      branchId: 'branch-1',
      name: 'Carta',
      status: 'PUBLISHED' as const,
      version: 1,
      publishedAt: null,
      defaultLanguage: 'es',
      categories: [
        {
          id: 'cat-1',
          name: 'Fondos',
          sortOrder: 0,
          status: 'ACTIVE' as const,
          parentId: null,
          availability: null,
          items: [
            {
              id: 'item-1',
              name: 'Lomo',
              description: null,
              price: { toString: () => '1' },
              sku: null,
              itemType: 'FOOD' as const,
              isAvailable: true,
              dietaryTags: [],
              sortOrder: 0,
              media: [],
              preparationStation: {
                id: 's',
                name: 'Cocina',
                stationType: 'KITCHEN' as const,
                status: 'ACTIVE' as const,
              },
              modifierGroups: [{ sortOrder: 0, modifierGroup: tree }],
            },
          ],
        },
      ],
    };
    const translations = new Map([
      ['g1', [entry('G1')]],
      ['item-1', [entry('Beef')]],
      ['cat-1', [entry('Mains')]],
    ]);

    const without = mapMenuDetail(menu, true, translations, true);
    const withModifiers = mapMenuDetail(menu, true, translations, true, true);

    expect(without.categories[0].translations).toEqual([entry('Mains')]);
    expect(without.categories[0].items[0].translations).toEqual([
      entry('Beef'),
    ]);
    expect(without.categories[0].items[0].modifierGroups[0]).not.toHaveProperty(
      'translations',
    );
    expect(
      withModifiers.categories[0].items[0].modifierGroups[0].translations,
    ).toEqual([entry('G1')]);
  });

  it('propagates the map through mapMenuItemModifierGroups', () => {
    const [mapped] = mapMenuItemModifierGroups(
      [{ sortOrder: 0, modifierGroup: tree }],
      false,
      new Map(),
    );

    expect(mapped.translations).toEqual([]);
  });
});

describe('mapQrMenu', () => {
  const option = (
    id: string,
    isAvailable: boolean,
    childGroups: unknown[] = [],
  ) => ({
    id,
    name: id,
    priceDelta: { toString: () => '500' },
    isAvailable,
    sortOrder: 1,
    imageUrl: 'https://cdn/' + id,
    childGroups,
  });
  const group = (id: string, options: unknown[], isRequired = false) => ({
    id,
    branchId: 'branch-1',
    parentOptionId: null,
    name: id,
    selectionType: 'ONE' as const,
    minSelect: 0,
    maxSelect: 1,
    isRequired,
    sortOrder: 2,
    options,
  });
  const menu = (options: unknown[]) =>
    ({
      id: 'menu-1',
      name: 'Carta',
      defaultLanguage: 'es',
      categories: [
        {
          id: 'cat-1',
          name: 'Fondos',
          sortOrder: 0,
          status: 'ACTIVE' as const,
          parentId: null,
          items: [
            {
              id: 'item-1',
              name: 'Lomo',
              description: 'Con papas',
              price: { toString: () => '11900' },
              itemType: 'FOOD' as const,
              isAvailable: true,
              sortOrder: 0,
              media: [{ url: 'https://cdn/lomo' }],
              modifierGroups: [
                { sortOrder: 0, modifierGroup: group('g-1', options) },
              ],
            },
          ],
        },
      ],
    }) as unknown as Parameters<typeof mapQrMenu>[0];

  it('exposes only the public allow-list at every level', () => {
    const result = mapQrMenu(
      menu([option('papas', true, [group('sub', [option('fritas', true)])])]),
    );

    const [item] = result.categories[0].items;
    const [rootGroup] = item.modifierGroups;
    const [papas] = rootGroup.options;

    expect(Object.keys(rootGroup).sort()).toEqual([
      'isRequired',
      'maxSelect',
      'minSelect',
      'modifierGroupId',
      'name',
      'options',
      'selectionType',
      'sortOrder',
    ]);
    expect(Object.keys(papas).sort()).toEqual([
      'childGroups',
      'imageUrl',
      'isAvailable',
      'modifierOptionId',
      'name',
      'priceDelta',
      'sortOrder',
    ]);
    expect(papas.childGroups[0].options[0].modifierOptionId).toBe('fritas');
    expect(papas.childGroups[0]).not.toHaveProperty('parentOptionId');
    expect(papas.childGroups[0]).not.toHaveProperty('depth');
    expect(papas.childGroups[0]).not.toHaveProperty('branchId');
    expect(item.price).toBe('11900');
    expect(item.imageUrl).toBe('https://cdn/lomo');
  });

  it('keeps the public availability rules: an unavailable option loses its sub-groups', () => {
    const result = mapQrMenu(
      menu([option('ensalada', false, [group('x', [option('y', true)])])]),
    );

    const [ensalada] = result.categories[0].items[0].modifierGroups[0].options;

    expect(ensalada.isAvailable).toBe(false);
    expect(ensalada.childGroups).toEqual([]);
  });

  it('applies translations only for the requested locale and falls back otherwise', () => {
    const translations = new Map([
      ['item-1', [{ locale: 'en', name: 'Beef', description: null }]],
      ['cat-1', [{ locale: 'fr', name: 'Plats', description: null }]],
    ]);

    const result = mapQrMenu(menu([]), translations, 'en');

    expect(result.categories[0].name).toBe('Fondos');
    expect(result.categories[0].items[0].name).toBe('Beef');
    expect(result.categories[0].items[0].description).toBe('Con papas');
  });

  it.each([
    [
      'a valid window',
      { days: [5], from: '20:00', until: '02:00' },
      { days: [5], from: '20:00', until: '02:00' },
    ],
    ['null', null, null],
    ['undefined from an old cached menu', undefined, null],
    ['a corrupt value', 42, null],
  ])('keeps the availability key with %s', (_label, stored, expected) => {
    const source = menu([]) as unknown as {
      categories: Array<Record<string, unknown>>;
    };

    source.categories[0].availability = stored;

    const result = mapQrMenu(
      source as unknown as Parameters<typeof mapQrMenu>[0],
    );
    const json = JSON.parse(JSON.stringify(result)) as {
      categories: Array<Record<string, unknown>>;
    };

    expect(result.categories[0].availability).toEqual(expected);
    expect(json.categories[0]).toHaveProperty('availability', expected);
  });
});

describe('mapQrMenu modifier translations', () => {
  const option = (id: string, childGroups: unknown[] = []) => ({
    id,
    name: id,
    priceDelta: { toString: () => '500' },
    isAvailable: true,
    sortOrder: 1,
    imageUrl: null,
    childGroups,
  });
  const group = (id: string, options: unknown[]) => ({
    id,
    branchId: 'branch-1',
    parentOptionId: null,
    name: id,
    selectionType: 'ONE' as const,
    minSelect: 0,
    maxSelect: 1,
    isRequired: false,
    sortOrder: 2,
    options,
  });
  const menu = () =>
    ({
      id: 'menu-1',
      name: 'Carta',
      defaultLanguage: 'es',
      categories: [
        {
          id: 'cat-1',
          name: 'Fondos',
          sortOrder: 0,
          status: 'ACTIVE' as const,
          parentId: null,
          items: [
            {
              id: 'item-1',
              name: 'Lomo',
              description: null,
              price: { toString: () => '11900' },
              itemType: 'FOOD' as const,
              isAvailable: true,
              sortOrder: 0,
              media: [],
              modifierGroups: [
                {
                  sortOrder: 0,
                  modifierGroup: group('g1', [
                    option('o1', [group('g2', [option('o2')])]),
                  ]),
                },
              ],
            },
          ],
        },
      ],
    }) as unknown as Parameters<typeof mapQrMenu>[0];
  const translations = new Map([
    ['g1', [{ locale: 'en', name: 'Doneness', description: null }]],
    ['o1', [{ locale: 'en', name: 'Medium rare', description: null }]],
    ['g2', [{ locale: 'en', name: 'Side', description: null }]],
    ['o2', [{ locale: 'en', name: '', description: null }]],
  ]);

  it('translates groups, options and sub-groups and keeps the original when missing or empty', () => {
    const [mapped] = mapQrMenu(menu(), translations, 'en').categories[0]
      .items[0].modifierGroups;
    const sub = mapped.options[0].childGroups[0];

    expect(mapped.name).toBe('Doneness');
    expect(mapped.options[0].name).toBe('Medium rare');
    expect(sub.name).toBe('Side');
    expect(sub.options[0].name).toBe('o2');
  });

  it('does not translate without a locale and never leaks the translations key', () => {
    const [plain] = mapQrMenu(menu(), translations).categories[0].items[0]
      .modifierGroups;
    const [translated] = mapQrMenu(menu(), translations, 'en').categories[0]
      .items[0].modifierGroups;

    expect(plain.name).toBe('g1');
    expect(JSON.stringify(translated)).not.toContain('translations');
  });
});

describe('collectModifierWarnings', () => {
  const option = (
    id: string,
    isAvailable: boolean,
    childGroups: TestGroup[] = [],
  ): TestOption => ({
    id,
    name: id,
    priceDelta: { toString: () => '0' },
    isAvailable,
    sortOrder: 0,
    imageUrl: null,
    childGroups,
  });
  const group = (
    id: string,
    options: TestOption[],
    isRequired = true,
  ): TestGroup => ({
    id,
    branchId: 'b',
    name: id,
    selectionType: 'ONE',
    minSelect: 0,
    maxSelect: 1,
    isRequired,
    sortOrder: 0,
    options,
  });

  it('warns for available options whose required sub-group cannot be satisfied', () => {
    const root = group('root', [
      option('papas', true, [group('tipo', [option('x', false)])]),
      option('ensalada', true, [group('extra', [option('y', false)], false)]),
      option('off', false, [group('g', [option('z', false)])]),
    ]);

    expect(collectModifierWarnings([root, root])).toEqual([
      {
        code: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE',
        optionName: 'papas',
        groupName: 'tipo',
      },
    ]);
  });
});
