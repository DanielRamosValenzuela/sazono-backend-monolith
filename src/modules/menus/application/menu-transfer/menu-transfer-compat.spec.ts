import { Prisma } from '@prisma/client';
import { DIETARY_TAGS } from '../../domain/dietary-tags';
import {
  ISSUE_CATALOG,
  ISSUE_MESSAGES,
  type ImportContext,
  type ImportPlan,
} from '../../domain/menu-transfer';
import {
  buildTransferDocument,
  type ExportCategory,
  type ExportGroup,
  type ExportItem,
} from './menu-export-builder';
import { loadMenuTransferTranslations } from './menu-transfer-source';
import { sourceMenuFixture } from './menu-transfer-fixtures-spec';
import { planMenuImport } from './plan-menu-import';
import { writeMenuImportPlan } from './write-menu-import-plan';
import type { PrismaService } from '../../../../common/prisma/prisma.service';

const window = { days: [1, 2, 3, 4, 5], from: '07:00', until: '12:00' };

const exportGroup = (
  id: string,
  overrides: Partial<ExportGroup> = {},
): ExportGroup => ({
  id,
  name: `Grupo ${id}`,
  selectionType: 'ONE',
  minSelect: 1,
  maxSelect: 1,
  isRequired: true,
  sortOrder: 0,
  options: [],
  ...overrides,
});

const exportItem = (
  id: string,
  overrides: Partial<ExportItem> = {},
): ExportItem => ({
  id,
  name: `Item ${id}`,
  description: null,
  price: new Prisma.Decimal('9000.00'),
  sku: null,
  itemType: 'FOOD',
  isAvailable: true,
  dietaryTags: [],
  sortOrder: 0,
  media: [],
  preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
  modifierGroups: [],
  ...overrides,
});

const exportCategory = (
  id: string,
  overrides: Partial<ExportCategory> = {},
): ExportCategory => ({
  id,
  name: `Cat ${id}`,
  sortOrder: 0,
  status: 'ACTIVE',
  parentId: null,
  items: [],
  ...overrides,
});

const row = (entityId: string, locale: string, value: string) => ({
  entityId,
  locale,
  fieldName: 'name',
  translatedValue: value,
});

const build = (
  categories: ExportCategory[],
  translations: ReturnType<typeof row>[] = [],
) =>
  buildTransferDocument({
    menu: { name: 'Carta', defaultLanguage: 'es', categories },
    branchName: 'Central',
    translations,
    exportedAt: new Date('2026-12-05T10:00:00.000Z'),
  });

const richCategories = (): ExportCategory[] => {
  const leaf = exportGroup('g-leaf', {
    name: 'Hoja',
    options: [
      {
        id: 'o-leaf',
        name: 'Pimienta',
        priceDelta: '100',
        isAvailable: true,
        sortOrder: 0,
        imageUrl: null,
      },
    ],
  });
  const root = exportGroup('g-root', {
    name: 'Punto',
    options: [
      {
        id: 'o-root',
        name: 'Medio',
        priceDelta: '0',
        isAvailable: true,
        sortOrder: 0,
        imageUrl: null,
        childGroups: [leaf],
      },
      {
        id: 'o-root-2',
        name: 'Cocido',
        priceDelta: '500',
        isAvailable: true,
        sortOrder: 1,
        imageUrl: null,
      },
    ],
  });

  return [
    exportCategory('c-root', {
      availability: window,
      items: [
        exportItem('i1', {
          name: 'Lomo',
          dietaryTags: [...DIETARY_TAGS],
          modifierGroups: [{ sortOrder: 0, modifierGroup: root }],
        }),
      ],
    }),
    exportCategory('c-child', {
      parentId: 'c-root',
      name: 'Noche',
      availability: { days: null, from: '20:00', until: '02:00' },
      items: [exportItem('i2', { name: 'Sopa' })],
    }),
  ];
};

const richTranslations = () => [
  row('c-root', 'en', 'Mains'),
  row('i1', 'en', 'Beef'),
  row('g-root', 'en', 'Doneness'),
  row('g-root', 'es', 'Punto'),
  row('g-root', 'fr', 'Cuisson'),
  row('o-root', 'en', 'Medium'),
  row('g-leaf', 'en', 'Spice'),
  row('o-leaf', 'en', 'Pepper'),
];

const context = (): ImportContext => ({
  stations: [
    {
      id: 'st-kitchen',
      name: 'Cocina',
      stationType: 'KITCHEN',
      status: 'ACTIVE',
    },
  ],
  rootGroups: [],
  supabaseUrl: 'https://abc.supabase.co',
});

const planOf = (
  document: unknown,
  rootGroups: ImportContext['rootGroups'] = [],
) =>
  planMenuImport({
    document,
    source: { format: 'json' },
    context: { ...context(), rootGroups },
    options: {
      name: null,
      nameSuffix: ' (copia)',
      createMissingStations: false,
      defaultStationId: null,
    },
  });

const codes = (issues: Array<{ code: string }>) =>
  issues.map((issue) => issue.code);

const categoryDoc = (overrides: Record<string, unknown> = {}) => ({
  name: 'Desayuno',
  status: 'ACTIVE',
  translations: {},
  children: [],
  items: [
    {
      name: 'Tostadas',
      price: '3500',
      itemType: 'FOOD',
      station: 'Cocina',
    },
  ],
  ...overrides,
});

const groupDoc = (overrides: Record<string, unknown> = {}) => ({
  key: 'g1',
  name: 'Punto',
  selectionType: 'ONE',
  minSelect: 1,
  maxSelect: 1,
  isRequired: true,
  options: [
    { name: 'Medio', priceDelta: '0' },
    { name: 'Cocido', priceDelta: '500' },
  ],
  ...overrides,
});

const documentWithGroup = (groupOverrides: Record<string, unknown> = {}) => ({
  format: 'sazono-menu',
  version: 1,
  menu: { name: 'Carta', defaultLanguage: 'es' },
  stations: [{ name: 'Cocina', stationType: 'KITCHEN' }],
  modifierGroups: [groupDoc(groupOverrides)],
  categories: [
    categoryDoc({
      items: [
        {
          name: 'Lomo',
          price: '12500',
          itemType: 'FOOD',
          station: 'Cocina',
          modifierGroups: ['g1'],
        },
      ],
    }),
  ],
});

describe('export of schedules, modifier translations and dietary tags', () => {
  it('exports the category schedule and null when there is none', () => {
    const document = build(richCategories());

    expect(document.categories[0].availability).toEqual(window);
    expect(document.categories[0].children[0].availability).toEqual({
      days: null,
      from: '20:00',
      until: '02:00',
    });
    expect(
      build([exportCategory('c', { availability: null })]).categories[0]
        .availability,
    ).toBeNull();
    expect(build([exportCategory('c')]).categories[0].availability).toBeNull();
  });

  it('drops a stored schedule that is no longer valid instead of exporting it', () => {
    const document = build([
      exportCategory('c', { availability: { days: [9], from: null } }),
      exportCategory('d', { availability: 'x', sortOrder: 1 }),
    ]);

    expect(document.categories.map((entry) => entry.availability)).toEqual([
      null,
      null,
    ]);
  });

  it('exports es and en translations of groups and options at every level', () => {
    const document = build(richCategories(), richTranslations());
    const [root] = document.modifierGroups;
    const [medium, cooked] = root.options;
    const [leaf] = medium.childGroups;

    expect(root.translations).toEqual({
      en: { name: 'Doneness' },
      es: { name: 'Punto' },
    });
    expect(medium.translations).toEqual({ en: { name: 'Medium' } });
    expect(cooked.translations).toEqual({});
    expect(leaf.translations).toEqual({ en: { name: 'Spice' } });
    expect(leaf.options[0].translations).toEqual({ en: { name: 'Pepper' } });
    expect(JSON.stringify(document)).not.toContain('Cuisson');
  });

  it('exports every dietary tag of the catalog in the order stored', () => {
    const document = build(richCategories());

    expect(document.categories[0].items[0].dietaryTags).toEqual([
      ...DIETARY_TAGS,
    ]);
  });
});

describe('loadMenuTransferTranslations', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const prisma = { translation: { findMany } } as unknown as PrismaService;

  beforeEach(() => {
    findMany.mockClear();
  });

  it('asks for the translations of the groups and options linked to the menu in the same statement', async () => {
    const fixture = sourceMenuFixture();
    const [category] = fixture.categories;
    const [item] = category.items;
    const [link] = item.modifierGroups;
    const nested = {
      ...link.modifierGroup,
      options: [
        {
          ...link.modifierGroup.options[0],
          childGroups: [
            {
              ...link.modifierGroup,
              id: 'group-2',
              options: [{ ...link.modifierGroup.options[0], id: 'option-2' }],
            },
          ],
        },
      ],
    };
    const menu = sourceMenuFixture({
      categories: [
        {
          ...category,
          items: [
            { ...item, modifierGroups: [{ ...link, modifierGroup: nested }] },
          ],
        },
      ],
    });

    await loadMenuTransferTranslations(prisma, menu as never);

    expect(findMany).toHaveBeenCalledTimes(1);

    const { OR } = findMany.mock.calls[0][0].where as {
      OR: Array<{ entityType: unknown; entityId: { in: string[] } }>;
    };

    expect(OR).toHaveLength(3);
    expect(OR[2].entityType).toEqual({
      in: ['MODIFIER_GROUP', 'MODIFIER_OPTION'],
    });
    expect([...OR[2].entityId.in].sort()).toEqual([
      'group-1',
      'group-2',
      'option-1',
      'option-2',
    ]);
  });

  it('adds no modifier clause when no product links a group', async () => {
    const fixture = sourceMenuFixture();
    const [category] = fixture.categories;
    const [item] = category.items;
    const menu = sourceMenuFixture({
      categories: [{ ...category, items: [{ ...item, modifierGroups: [] }] }],
    });

    await loadMenuTransferTranslations(prisma, menu as never);

    expect(findMany.mock.calls[0][0].where.OR).toHaveLength(2);
  });
});

describe('planning schedules', () => {
  it('plans the schedule of root and child categories normalized', () => {
    const { report, plan } = planOf({
      ...documentWithGroup(),
      modifierGroups: [],
      categories: [
        categoryDoc({
          availability: { days: [5, 1, 1, 3], from: '07:00', until: '12:00' },
          children: [
            categoryDoc({
              name: 'Noche',
              availability: { from: '20:00', until: '02:00' },
            }),
          ],
        }),
      ],
    });

    expect(report.valid).toBe(true);
    expect(plan?.categories[0].availability).toEqual({
      days: [1, 3, 5],
      from: '07:00',
      until: '12:00',
    });
    expect(plan?.categories[1].availability).toEqual({
      days: null,
      from: '20:00',
      until: '02:00',
    });
  });

  it('plans null for absent, null and legacy files without the field', () => {
    const { plan } = planOf({
      ...documentWithGroup(),
      modifierGroups: [],
      categories: [
        categoryDoc({ availability: null }),
        categoryDoc({ name: 'Otra' }),
      ],
    });

    expect(plan?.categories.map((entry) => entry.availability)).toEqual([
      null,
      null,
    ]);
  });

  it.each([
    ['one time only', { days: [1], from: '07:00' }],
    ['same time', { from: '07:00', until: '07:00' }],
    ['no restriction', { days: [1, 2, 3, 4, 5, 6, 7] }],
    ['empty days', { days: [] }],
    ['day out of range', { days: [8] }],
    ['bad time', { from: '7am', until: '12:00' }],
    ['string', 'siempre'],
    ['array', [1, 2]],
    ['number', 5],
  ])(
    'rejects %s with CATEGORY_AVAILABILITY_INVALID at the field',
    (_label, value) => {
      const { report, plan } = planOf({
        ...documentWithGroup(),
        modifierGroups: [],
        categories: [
          categoryDoc({
            children: [categoryDoc({ name: 'Hija', availability: value })],
          }),
        ],
      });

      expect(plan).toBeNull();
      expect(report.errors).toEqual([
        expect.objectContaining({
          code: 'CATEGORY_AVAILABILITY_INVALID',
          path: 'categories[0].children[0].availability',
        }),
      ]);
      expect(report.errors[0].message).toContain('ventana horaria');
    },
  );
});

describe('planning modifier translations', () => {
  const translated = (extra: Record<string, unknown> = {}) =>
    documentWithGroup({
      translations: { en: { name: 'Doneness' }, es: { name: 'Punto' } },
      options: [
        {
          name: 'Medio',
          priceDelta: '0',
          translations: { EN: { name: 'Medium' } },
          childGroups: [
            {
              name: 'Salsa',
              selectionType: 'MANY',
              minSelect: 0,
              maxSelect: 2,
              translations: { en: { name: 'Sauce' } },
              options: [
                {
                  name: 'Pimienta',
                  priceDelta: '100',
                  translations: { en: { name: 'Pepper' } },
                },
              ],
            },
          ],
        },
        { name: 'Cocido', priceDelta: '500' },
      ],
      ...extra,
    });

  it('plans the translations of created groups and options at every level', () => {
    const { report, plan } = planOf(translated());
    const byEntity = (type: string) =>
      plan?.translations.filter((entry) => entry.entityType === type) ?? [];
    const rootGroup = plan?.groups.find((entry) => entry.level === 1);
    const childGroup = plan?.groups.find((entry) => entry.level === 2);
    const medium = plan?.options.find((entry) => entry.name === 'Medio');
    const pepper = plan?.options.find((entry) => entry.name === 'Pimienta');

    expect(report.valid).toBe(true);
    expect(byEntity('MODIFIER_GROUP').map((entry) => entry.entityId)).toEqual([
      rootGroup?.id,
      rootGroup?.id,
      childGroup?.id,
    ]);
    expect(byEntity('MODIFIER_OPTION').map((entry) => entry.entityId)).toEqual([
      medium?.id,
      pepper?.id,
    ]);
    expect(
      byEntity('MODIFIER_GROUP').map((entry) => [
        entry.locale,
        entry.fieldName,
        entry.translatedValue,
      ]),
    ).toEqual([
      ['en', 'name', 'Doneness'],
      ['es', 'name', 'Punto'],
      ['en', 'name', 'Sauce'],
    ]);
    expect(report.summary.translations).toBe(5);
  });

  it('does not translate a group that is reused from the target branch', () => {
    const first = planOf(translated());
    const existing = {
      id: 'existing-group',
      name: 'Punto',
      selectionType: 'ONE',
      minSelect: 1,
      maxSelect: 1,
      isRequired: true,
      options: [
        {
          name: 'Medio',
          priceDelta: '0',
          childGroups: [
            {
              name: 'Salsa',
              selectionType: 'MANY',
              minSelect: 0,
              maxSelect: 2,
              isRequired: false,
              options: [{ name: 'Pimienta', priceDelta: '100' }],
            },
          ],
        },
        { name: 'Cocido', priceDelta: '500' },
      ],
    };
    const reused = planOf(translated(), [existing]);

    expect(first.report.summary.modifierGroupsCreated).toBe(1);
    expect(reused.report.valid).toBe(true);
    expect(reused.report.summary).toMatchObject({
      modifierGroupsCreated: 0,
      modifierGroupsReused: 1,
      translations: 0,
    });
    expect(reused.plan?.translations).toEqual([]);
  });

  it('does not translate a group that no product uses', () => {
    const document = translated();
    const { report, plan } = planOf({
      ...document,
      categories: [categoryDoc()],
    });

    expect(codes(report.warnings)).toContain('MODIFIER_GROUP_UNUSED');
    expect(plan?.translations).toEqual([]);
  });

  it('applies the locale rules of the translations module', () => {
    const { report, plan } = planOf(
      documentWithGroup({
        translations: {
          en: { name: 'Doneness' },
          'en-US': { name: 'Cooking' },
          fr: { name: 'Cuisson' },
          EN_gb: { name: 'Level' },
        },
      }),
    );

    expect(
      plan?.translations.map((entry) => [entry.locale, entry.translatedValue]),
    ).toEqual([['en', 'Doneness']]);
    expect(codes(report.warnings)).toEqual([
      'TRANSLATION_LOCALE_DUPLICATE',
      'TRANSLATION_LOCALE_UNSUPPORTED',
      'TRANSLATION_LOCALE_DUPLICATE',
    ]);
  });

  it.each([
    ['name too long', { en: { name: 'x'.repeat(121) } }, 'TOO_LONG'],
    ['control chars', { en: { name: 'a\u0000b' } }, 'TEXT_INVALID'],
    ['not an object', { en: 'Doneness' }, 'TYPE_INVALID'],
    ['translations as array', [], 'TYPE_INVALID'],
  ])('reports %s with its path', (_label, translations, code) => {
    const { report, plan } = planOf(documentWithGroup({ translations }));

    expect(plan).toBeNull();
    expect(report.errors).toEqual([
      expect.objectContaining({
        code,
        path: expect.stringContaining('modifierGroups[0].translations'),
      }),
    ]);
  });

  it('survives hostile schedule and translation values', () => {
    const hostile = [
      '{"__proto__":{"days":[1]},"name":"x"}',
      '{"days":{"length":9},"from":{},"until":[]}',
      '{"translations":{"__proto__":{"name":"p"},"constructor":{"name":"c"}}}',
    ].map((text) => JSON.parse(text) as Record<string, unknown>);

    for (const value of hostile) {
      const { report } = planOf({
        ...documentWithGroup({
          translations: value.translations ?? value,
          options: [{ name: 'a', translations: value }],
        }),
        categories: [
          categoryDoc({
            availability: value,
            items: [
              {
                name: 'Lomo',
                price: '1',
                itemType: 'FOOD',
                station: 'Cocina',
                modifierGroups: ['g1'],
              },
            ],
          }),
        ],
      });

      expect(typeof report.valid).toBe('boolean');
    }

    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});

describe('issue catalog after phase 2', () => {
  it('retires the reserved modifier translation warning and adds the schedule error', () => {
    expect(ISSUE_CATALOG).not.toHaveProperty(
      'MODIFIER_TRANSLATIONS_NOT_COPIED',
    );
    expect(ISSUE_MESSAGES).not.toHaveProperty(
      'MODIFIER_TRANSLATIONS_NOT_COPIED',
    );
    expect(ISSUE_CATALOG.CATEGORY_AVAILABILITY_INVALID).toEqual({
      severity: 'error',
      params: [],
    });
  });
});

type Call = { name: string; args: unknown };

const fakeTx = () => {
  const calls: Call[] = [];
  const record =
    (name: string, result: unknown = undefined) =>
    (args?: unknown) => {
      calls.push({ name, args });

      return Promise.resolve(result);
    };
  const tx = {
    $executeRaw: () => {
      calls.push({ name: 'lock', args: null });

      return Promise.resolve(1);
    },
    preparationStation: {
      findMany: record('stations.findMany', []),
      createMany: record('stations.createMany'),
    },
    modifierGroup: { createMany: record('groups.createMany') },
    modifierOption: { createMany: record('options.createMany') },
    menu: {
      findFirst: record('menu.findFirst', { version: 2 }),
      create: record('menu.create'),
    },
    menuCategory: { createMany: record('categories.createMany') },
    menuItem: { createMany: record('items.createMany') },
    menuItemMedia: { createMany: record('media.createMany') },
    menuItemModifierGroup: { createMany: record('links.createMany') },
    translation: { createMany: record('translations.createMany') },
  } as unknown as Prisma.TransactionClient;

  return { tx, calls };
};

type CreateManyArgs<T> = { data: T[] };

describe('writing schedules, modifier translations and dietary tags', () => {
  const exported = () =>
    JSON.parse(
      JSON.stringify(build(richCategories(), richTranslations())),
    ) as Record<string, unknown>;

  it('round-trips an exported menu: schedules, tags and translations reach the new rows', async () => {
    const { report, plan } = planOf(exported());

    expect(report.errors).toEqual([]);
    expect(report.valid).toBe(true);

    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan as ImportPlan, { branchId: 'target' });

    const get = <T>(name: string) =>
      calls.find((call) => call.name === name)?.args as CreateManyArgs<T>;
    const categories = get<{
      id: string;
      name: string;
      availability?: unknown;
    }>('categories.createMany').data;
    const items = get<{ name: string; dietaryTags: string[] }>(
      'items.createMany',
    ).data;
    const all = <T>(name: string) =>
      calls
        .filter((call) => call.name === name)
        .flatMap((call) => (call.args as CreateManyArgs<T>).data);
    const groups = {
      data: all<{ id: string; name: string }>('groups.createMany'),
    };
    const options = {
      data: all<{ id: string; name: string }>('options.createMany'),
    };
    const translations = calls
      .filter((call) => call.name === 'translations.createMany')
      .flatMap(
        (call) =>
          (
            call.args as CreateManyArgs<{
              entityType: string;
              entityId: string;
              locale: string;
              fieldName: string;
              translatedValue: string;
            }>
          ).data,
      );

    expect(
      categories.find((entry) => entry.name === 'Cat c-root')?.availability,
    ).toEqual(window);
    expect(
      categories.find((entry) => entry.name === 'Noche')?.availability,
    ).toEqual({
      days: null,
      from: '20:00',
      until: '02:00',
    });
    expect(items.find((entry) => entry.name === 'Lomo')?.dietaryTags).toEqual([
      ...DIETARY_TAGS,
    ]);
    expect(items.find((entry) => entry.name === 'Sopa')?.dietaryTags).toEqual(
      [],
    );

    const idOf = (list: Array<{ id: string; name: string }>, name: string) =>
      list.find((entry) => entry.name === name)?.id;
    const modifierRows = translations
      .filter((entry) => entry.entityType.startsWith('MODIFIER_'))
      .map((entry) => [
        entry.entityType,
        entry.entityId,
        entry.locale,
        entry.translatedValue,
      ]);

    expect(modifierRows).toEqual(
      expect.arrayContaining([
        ['MODIFIER_GROUP', idOf(groups.data, 'Punto'), 'en', 'Doneness'],
        ['MODIFIER_GROUP', idOf(groups.data, 'Punto'), 'es', 'Punto'],
        ['MODIFIER_GROUP', idOf(groups.data, 'Hoja'), 'en', 'Spice'],
        ['MODIFIER_OPTION', idOf(options.data, 'Medio'), 'en', 'Medium'],
        ['MODIFIER_OPTION', idOf(options.data, 'Pimienta'), 'en', 'Pepper'],
      ]),
    );
    expect(modifierRows).toHaveLength(5);
    expect(translations.map((entry) => entry.fieldName)).not.toContain(
      'description',
    );
  });

  it('omits the availability key for categories without a schedule', async () => {
    const { plan } = planOf({
      ...documentWithGroup(),
      modifierGroups: [],
      categories: [
        categoryDoc({ availability: window }),
        categoryDoc({ name: 'Otra' }),
      ],
    });
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan as ImportPlan, { branchId: 'target' });

    const data = (
      calls.find((call) => call.name === 'categories.createMany')
        ?.args as CreateManyArgs<Record<string, unknown>>
    ).data;

    expect(data[0]).toHaveProperty('availability', window);
    expect(data[1]).not.toHaveProperty('availability');
  });

  it('keeps the statement count of an import without extras and adds none for translations', async () => {
    const { plan } = planOf(exported());
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan as ImportPlan, { branchId: 'target' });

    expect(
      calls.filter((call) => call.name === 'translations.createMany'),
    ).toHaveLength(1);
    expect(calls.length).toBeLessThanOrEqual(18);
  });

  it('splits very large translation sets into several statements below the bind limit', async () => {
    const total = 12_001;
    const plan: ImportPlan = {
      menu: { id: 'menu-new', name: 'Carta', defaultLanguage: 'es' },
      stationsToCreate: [],
      groups: [],
      options: [],
      categories: [],
      items: [],
      translations: Array.from({ length: total }, (_unused, index) => ({
        entityType: 'MODIFIER_OPTION' as const,
        entityId: `option-${index}`,
        locale: 'en' as const,
        fieldName: 'name' as const,
        translatedValue: `Name ${index}`,
      })),
      groupsCreated: 0,
      groupsReused: 0,
      imagesDropped: 0,
    };
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'target' });

    const chunks = calls
      .filter((call) => call.name === 'translations.createMany')
      .map((call) => (call.args as CreateManyArgs<unknown>).data.length);

    expect(chunks).toEqual([5000, 5000, 2001]);
    expect(Math.max(...chunks) * 6).toBeLessThan(32_766);
  });
});
