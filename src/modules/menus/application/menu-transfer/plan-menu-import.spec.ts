import {
  ISSUE_CATALOG,
  type ContextRootGroup,
  type ContextStation,
  type ImportContext,
  type ImportOptions,
  type ImportSource,
} from '../../domain/menu-transfer';
import { csvToDocument, parseCsv } from './menu-csv';
import { planMenuImport } from './plan-menu-import';

const SUPABASE = 'https://abc.supabase.co';
const UUID = '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';
const IMAGE = `${SUPABASE}/storage/v1/object/public/menu-media/menu-items/${UUID}/0123456789abcdef.webp?v=1`;

const station = (
  id: string,
  name: string,
  overrides: Partial<ContextStation> = {},
): ContextStation => ({
  id,
  name,
  stationType: 'KITCHEN',
  status: 'ACTIVE',
  ...overrides,
});

const context = (overrides: Partial<ImportContext> = {}): ImportContext => ({
  stations: [
    station('st-kitchen', 'Cocina'),
    station('st-bar', 'Barra', { stationType: 'BAR' }),
  ],
  rootGroups: [],
  supabaseUrl: SUPABASE,
  ...overrides,
});

const options = (overrides: Partial<ImportOptions> = {}): ImportOptions => ({
  name: null,
  nameSuffix: ' (importada)',
  createMissingStations: false,
  defaultStationId: null,
  ...overrides,
});

const json: ImportSource = { format: 'json' };

const item = (overrides: Record<string, unknown> = {}) => ({
  name: 'Lomo',
  description: 'Con papas',
  price: '12500',
  sku: 'L-1',
  itemType: 'FOOD',
  station: 'Cocina',
  isAvailable: true,
  dietaryTags: [],
  imageUrl: null,
  translations: {},
  modifierGroups: [],
  ...overrides,
});

const category = (overrides: Record<string, unknown> = {}) => ({
  name: 'Fondos',
  status: 'ACTIVE',
  translations: {},
  children: [],
  items: [item()],
  ...overrides,
});

const group = (overrides: Record<string, unknown> = {}) => ({
  key: 'g1',
  name: 'Punto',
  selectionType: 'ONE',
  minSelect: 1,
  maxSelect: 1,
  isRequired: true,
  options: [
    {
      name: 'Medio',
      priceDelta: '0',
      isAvailable: true,
      imageUrl: null,
      childGroups: [],
    },
    {
      name: 'Bien cocido',
      priceDelta: '500',
      isAvailable: true,
      imageUrl: null,
      childGroups: [],
    },
  ],
  ...overrides,
});

const documentOf = (overrides: Record<string, unknown> = {}) => ({
  format: 'sazono-menu',
  version: 1,
  exportedAt: '2026-12-04T00:00:00.000Z',
  source: { branchName: 'Central', menuName: 'Carta verano' },
  menu: { name: 'Carta verano', defaultLanguage: 'es' },
  stations: [{ name: 'Cocina', stationType: 'KITCHEN' }],
  modifierGroups: [],
  categories: [category()],
  ...overrides,
});

const plan = (
  document: unknown,
  extra: {
    context?: ImportContext;
    options?: ImportOptions;
    source?: ImportSource;
  } = {},
) =>
  planMenuImport({
    document,
    source: extra.source ?? json,
    context: extra.context ?? context(),
    options: extra.options ?? options(),
  });

const codes = (issues: Array<{ code: string }>) =>
  issues.map((issue) => issue.code);

const csvPlan = (
  text: string,
  extra: { context?: ImportContext; options?: ImportOptions } = {},
) => {
  const parsed = parseCsv(text);
  const { document, locate, issues } = csvToDocument(
    parsed.records,
    parsed.rowNumbers,
  );

  return plan(document, {
    ...extra,
    source: { format: 'csv', locate, issues },
  });
};

describe('planMenuImport', () => {
  describe('valid documents', () => {
    it('maps counters, ids and the new menu name', () => {
      const { report, plan: result } = plan(
        documentOf({
          categories: [
            category({
              translations: { en: { name: 'Mains' } },
              children: [
                {
                  name: 'Carnes',
                  status: 'HIDDEN',
                  translations: {},
                  children: [],
                  items: [
                    item({
                      name: 'Costillar',
                      translations: {
                        en: { name: 'Ribs', description: 'Smoked' },
                      },
                    }),
                  ],
                },
              ],
            }),
          ],
        }),
      );

      expect(report.valid).toBe(true);
      expect(report.format).toBe('json');
      expect(report.menuName).toBe('Carta verano (importada)');
      expect(report.summary).toMatchObject({
        categories: 2,
        items: 2,
        translations: 3,
        modifierGroupsCreated: 0,
        itemsWithoutStation: 0,
      });
      expect(result?.menu.name).toBe('Carta verano (importada)');
      expect(result?.categories).toHaveLength(2);
      expect(result?.categories[1].parentId).toBe(result?.categories[0].id);
      expect(result?.items[0].categoryId).toBe(result?.categories[0].id);
      expect(result?.items[0].preparationStationId).toBe('st-kitchen');
      expect(result?.items[0].sortOrder).toBe(0);
      expect(result?.translations).toHaveLength(3);
    });

    it('uses the given name and trims the default name to 120 characters', () => {
      const named = plan(documentOf(), {
        options: options({ name: 'Mi carta' }),
      });
      const longName = 'x'.repeat(120);
      const trimmed = plan(
        documentOf({ menu: { name: longName, defaultLanguage: 'es' } }),
      );

      expect(named.report.menuName).toBe('Mi carta');
      expect(trimmed.report.menuName).toHaveLength(120);
      expect(trimmed.report.menuName.endsWith(' (importada)')).toBe(true);
    });

    it('falls back to es with a warning for unknown default languages', () => {
      const { report, plan: result } = plan(
        documentOf({ menu: { name: 'M', defaultLanguage: 'pt' } }),
      );

      expect(codes(report.warnings)).toContain('DEFAULT_LANGUAGE_FALLBACK');
      expect(result?.menu.defaultLanguage).toBe('es');
      expect(
        plan(documentOf({ menu: { name: 'M', defaultLanguage: 'en' } })).plan
          ?.menu.defaultLanguage,
      ).toBe('en');
    });

    it('keeps array order as sortOrder', () => {
      const { plan: result } = plan(
        documentOf({
          categories: [
            category({
              items: [item({ name: 'A' }), item({ name: 'B' })],
            }),
            category({ name: 'Bebidas', items: [item({ name: 'C' })] }),
          ],
        }),
      );

      expect(result?.categories.map((entry) => entry.sortOrder)).toEqual([
        0, 1,
      ]);
      expect(result?.items.map((entry) => entry.sortOrder)).toEqual([0, 1, 0]);
    });
  });

  describe('field errors', () => {
    it.each([
      ['price', { price: '-5' }, 'PRICE_INVALID'],
      ['price', { price: '12,5' }, 'PRICE_INVALID'],
      ['price', { price: 12.5 }, 'PRICE_INVALID'],
      ['price', { price: 1234567890 }, 'PRICE_INVALID'],
      ['price', { price: undefined }, 'REQUIRED'],
      ['name', { name: '' }, 'REQUIRED'],
      ['name', { name: 'x'.repeat(121) }, 'TOO_LONG'],
      ['name', { name: 'a\u0000b' }, 'TEXT_INVALID'],
      ['name', { name: 5 }, 'TYPE_INVALID'],
      ['itemType', { itemType: 'SOUP' }, 'ENUM_INVALID'],
      ['itemType', { itemType: undefined }, 'REQUIRED'],
      ['dietaryTags', { dietaryTags: ['FOO'] }, 'DIETARY_TAG_UNKNOWN'],
      ['description', { description: 'x'.repeat(1001) }, 'TOO_LONG'],
      ['sku', { sku: 'x'.repeat(61) }, 'TOO_LONG'],
      ['isAvailable', { isAvailable: 'yes' }, 'TYPE_INVALID'],
    ])('reports %s with %s as %s at the exact path', (field, patch, code) => {
      const { report, plan: result } = plan(
        documentOf({ categories: [category({ items: [item(patch)] })] }),
      );

      expect(result).toBeNull();
      expect(report.valid).toBe(false);
      expect(report.errors[0]).toMatchObject({
        code,
        path: `categories[0].items[0].${field}`,
      });
      expect(typeof report.errors[0].message).toBe('string');
    });

    it('accepts the boundary values of the creation DTOs', () => {
      const { report } = plan(
        documentOf({
          categories: [
            category({
              name: 'c'.repeat(100),
              items: [
                item({
                  name: 'n'.repeat(120),
                  description: 'd'.repeat(1000),
                  sku: 's'.repeat(60),
                  price: '999999999',
                }),
              ],
            }),
          ],
        }),
      );

      expect(report.valid).toBe(true);
    });

    it('rejects a station name of 81 characters and a category name of 101', () => {
      const station81 = 'e'.repeat(81);
      const { report } = plan(
        documentOf({
          categories: [
            category({
              name: 'c'.repeat(101),
              items: [item({ station: station81 })],
            }),
          ],
        }),
      );

      expect(report.errors.map((entry) => entry.path)).toEqual(
        expect.arrayContaining([
          'categories[0].name',
          'categories[0].items[0].station',
        ]),
      );
      expect(codes(report.errors)).toEqual(
        expect.arrayContaining(['TOO_LONG']),
      );
    });

    it('rejects U+0000 anywhere in the file text', () => {
      const { report } = plan(
        documentOf({
          categories: [category({ name: 'Fon\u0000dos' })],
        }),
      );

      expect(report.errors[0]).toMatchObject({
        code: 'TEXT_INVALID',
        path: 'categories[0].name',
      });
    });

    it('reports duplicate category names case insensitively per level', () => {
      const { report } = plan(
        documentOf({
          categories: [
            category({ name: 'Fondos' }),
            category({ name: ' fondos ' }),
          ],
        }),
      );

      expect(report.errors[0]).toMatchObject({
        code: 'CATEGORY_NAME_DUPLICATE',
        path: 'categories[1].name',
      });
    });

    it('stops at the fourth category level without descending', () => {
      const level4 = { ...category({ name: 'N4' }), children: [] };
      const level3 = category({ name: 'N3', children: [level4] });
      const level2 = category({ name: 'N2', children: [level3], items: [] });
      const level1 = category({ name: 'N1', children: [level2], items: [] });
      const { report } = plan(documentOf({ categories: [level1] }));

      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]).toMatchObject({
        code: 'CATEGORY_DEPTH_EXCEEDED',
        path: 'categories[0].children[0].children[0].children',
      });
      expect(report.summary.categories).toBe(3);
    });

    it('reports NO_ITEMS when the file has no products', () => {
      const { report } = plan(
        documentOf({ categories: [category({ items: [] })] }),
      );

      expect(codes(report.errors)).toEqual(['NO_ITEMS']);
    });

    it('warns on zero price and duplicate item names in the same category', () => {
      const { report } = plan(
        documentOf({
          categories: [
            category({
              items: [item({ price: '0' }), item({ price: '1' })],
            }),
          ],
        }),
      );

      expect(report.valid).toBe(true);
      expect(codes(report.warnings)).toEqual([
        'ITEM_PRICE_ZERO',
        'ITEM_NAME_DUPLICATE',
      ]);
    });
  });

  describe('limits and truncation', () => {
    it('stops with LIMIT_EXCEEDED above 500 products', () => {
      const items = Array.from({ length: 501 }, (_, index) =>
        item({ name: `P${index}` }),
      );
      const { report, plan: result } = plan(
        documentOf({ categories: [category({ items })] }),
      );

      expect(result).toBeNull();
      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]).toMatchObject({
        code: 'LIMIT_EXCEEDED',
        params: { limit: 500, what: 'items' },
      });
      expect(report.errors[0].message).toContain('500 productos');
    });

    it('accepts exactly 500 products', () => {
      const items = Array.from({ length: 500 }, (_, index) =>
        item({ name: `P${index}` }),
      );

      expect(
        plan(documentOf({ categories: [category({ items })] })).report.valid,
      ).toBe(true);
    });

    it('limits categories, root groups, groups, options and options per group', () => {
      const categories = Array.from({ length: 151 }, (_, index) =>
        category({ name: `C${index}`, items: [] }),
      );
      const rootGroups = Array.from({ length: 101 }, (_, index) =>
        group({ key: `k${index}`, options: [] }),
      );
      const optionsPerGroup = Array.from({ length: 201 }, (_, index) => ({
        name: `O${index}`,
      }));

      expect(
        plan(documentOf({ categories })).report.errors[0].params,
      ).toMatchObject({ what: 'categories' });
      expect(
        plan(documentOf({ modifierGroups: rootGroups })).report.errors[0]
          .params,
      ).toMatchObject({ what: 'rootGroups' });
      expect(
        plan(
          documentOf({
            modifierGroups: [group({ options: optionsPerGroup })],
          }),
        ).report.errors[0].params,
      ).toMatchObject({ what: 'optionsPerGroup' });
    });

    it('limits the total of options and groups', () => {
      const manyOptions = (count: number) =>
        Array.from({ length: count }, (_, index) => ({ name: `O${index}` }));
      const tenGroups = Array.from({ length: 11 }, (_, index) =>
        group({ key: `k${index}`, options: manyOptions(200) }),
      );
      const nested = (index: number) =>
        group({
          key: `n${index}`,
          options: [
            {
              name: 'x',
              childGroups: [
                group({ options: [] }),
                group({ options: [] }),
                group({ options: [] }),
              ],
            },
          ],
        });
      const manyGroups = Array.from({ length: 100 }, (_, index) =>
        nested(index),
      );

      expect(
        plan(documentOf({ modifierGroups: tenGroups })).report.errors[0].params,
      ).toMatchObject({ what: 'options', limit: 2000 });
      expect(
        plan(documentOf({ modifierGroups: manyGroups })).report.errors[0]
          .params,
      ).toMatchObject({ what: 'groups', limit: 300 });
    });

    it('caps reported issues at 200 while keeping real totals', () => {
      const items = Array.from({ length: 250 }, (_, index) =>
        item({ name: `P${index}`, price: 'abc' }),
      );
      const { report } = plan(
        documentOf({ categories: [category({ items })] }),
      );

      expect(report.errors).toHaveLength(200);
      expect(report.totalErrors).toBe(250);
      expect(report.truncated).toBe(true);
    });
  });

  describe('stations', () => {
    const missing = documentOf({
      categories: [
        category({
          items: [
            item({ name: 'A', station: 'Parrilla' }),
            item({ name: 'B', station: 'parrilla' }),
          ],
        }),
      ],
      stations: [{ name: 'Parrilla', stationType: 'KITCHEN' }],
    });

    it('matches by trimmed, NFC, case insensitive name', () => {
      const { report, plan: result } = plan(
        documentOf({
          categories: [category({ items: [item({ station: ' COCINA ' })] })],
        }),
      );

      expect(report.summary.stations).toEqual([
        {
          name: 'Cocina',
          resolution: 'MATCHED',
          targetStationId: 'st-kitchen',
          itemCount: 1,
        },
      ]);
      expect(result?.items[0].preparationStationId).toBe('st-kitchen');
    });

    it('fails with STATION_NOT_FOUND by default', () => {
      const { report } = plan(missing);

      expect(report.errors[0]).toMatchObject({
        code: 'STATION_NOT_FOUND',
        path: 'categories[0].items[0].station',
        params: { station: 'Parrilla' },
      });
      expect(report.summary.stations[0].resolution).toBe('MISSING');
    });

    it('creates one station per normalized name with the type of the file', () => {
      const { report, plan: result } = plan(missing, {
        options: options({ createMissingStations: true }),
      });

      expect(report.valid).toBe(true);
      expect(report.summary.stations).toEqual([
        {
          name: 'Parrilla',
          resolution: 'CREATE',
          targetStationId: null,
          itemCount: 2,
        },
      ]);
      expect(result?.stationsToCreate).toHaveLength(1);
      expect(result?.stationsToCreate[0]).toMatchObject({
        name: 'Parrilla',
        stationType: 'KITCHEN',
      });
      expect(result?.items[0].preparationStationId).toBe(
        result?.stationsToCreate[0].id,
      );
      expect(result?.items[1].preparationStationId).toBe(
        result?.stationsToCreate[0].id,
      );
    });

    it('uses OTHER for created stations the file does not declare', () => {
      const { plan: result } = plan(
        documentOf({
          stations: [],
          categories: [category({ items: [item({ station: 'Nueva' })] })],
        }),
        { options: options({ createMissingStations: true }) },
      );

      expect(result?.stationsToCreate[0].stationType).toBe('OTHER');
    });

    it('falls back to the default station with a warning', () => {
      const { report, plan: result } = plan(missing, {
        options: options({ defaultStationId: 'st-bar' }),
      });

      expect(report.valid).toBe(true);
      expect(codes(report.warnings)).toEqual(['STATION_FALLBACK']);
      expect(report.summary.stations[0]).toMatchObject({
        resolution: 'FALLBACK',
        targetStationId: 'st-bar',
      });
      expect(
        result?.items.every((entry) => entry.preparationStationId === 'st-bar'),
      ).toBe(true);
    });

    it('creates named stations and uses the default only for products without station', () => {
      const { report, plan: result } = plan(
        documentOf({
          stations: [{ name: 'Parrilla', stationType: 'KITCHEN' }],
          categories: [
            category({
              items: [
                item({ name: 'A', station: 'Parrilla' }),
                item({ name: 'B', station: '' }),
              ],
            }),
          ],
        }),
        {
          options: options({
            createMissingStations: true,
            defaultStationId: 'st-bar',
          }),
        },
      );

      expect(report.valid).toBe(true);
      expect(report.summary.itemsWithoutStation).toBe(1);
      expect(result?.items[0].preparationStationId).toBe(
        result?.stationsToCreate[0].id,
      );
      expect(result?.items[1].preparationStationId).toBe('st-bar');
    });

    it('requires a station when none is given and there is no default', () => {
      const { report } = plan(
        documentOf({
          categories: [category({ items: [item({ station: undefined })] })],
        }),
      );

      expect(report.errors[0]).toMatchObject({
        code: 'STATION_REQUIRED',
        path: 'categories[0].items[0].station',
      });
      expect(report.summary.itemsWithoutStation).toBe(1);
    });

    it('uses an inactive station with a warning', () => {
      const { report, plan: result } = plan(documentOf(), {
        context: context({
          stations: [station('st-old', 'Cocina', { status: 'INACTIVE' })],
        }),
      });

      expect(report.valid).toBe(true);
      expect(codes(report.warnings)).toEqual(['STATION_INACTIVE']);
      expect(result?.items[0].preparationStationId).toBe('st-old');
    });

    it('ignores a default station that is not active in the target', () => {
      const { report } = plan(missing, {
        context: context({
          stations: [station('st-off', 'Barra', { status: 'INACTIVE' })],
        }),
        options: options({ defaultStationId: 'st-off' }),
      });

      expect(codes(report.errors)).toContain('STATION_NOT_FOUND');
    });
  });

  describe('modifier groups', () => {
    const withGroup = (groupOverrides: Record<string, unknown> = {}) =>
      documentOf({
        modifierGroups: [group(groupOverrides)],
        categories: [category({ items: [item({ modifierGroups: ['g1'] })] })],
      });

    it('creates the full tree when the target has no match and stores ONE with max 1', () => {
      const { report, plan: result } = plan(withGroup({ maxSelect: null }));

      expect(report.valid).toBe(true);
      expect(report.summary).toMatchObject({
        modifierGroupsCreated: 1,
        modifierGroupsReused: 0,
        optionsCreated: 2,
      });
      expect(result?.groups[0]).toMatchObject({
        level: 1,
        parentOptionId: null,
        maxSelect: 1,
        selectionType: 'ONE',
      });
      expect(result?.items[0].groupLinks).toEqual([
        { modifierGroupId: result?.groups[0].id, sortOrder: 0 },
      ]);
    });

    it('creates three levels with parent option ids and level markers', () => {
      const leaf = group({
        key: undefined,
        name: 'Hoja',
        options: [{ name: 'h1', priceDelta: '10' }],
      });
      const mid = group({
        key: undefined,
        name: 'Medio',
        options: [{ name: 'm1', priceDelta: '5', childGroups: [leaf] }],
      });
      const { plan: result } = plan(
        withGroup({
          options: [{ name: 'r1', priceDelta: '0', childGroups: [mid] }],
        }),
      );

      expect(result?.groups.map((entry) => entry.level)).toEqual([1, 2, 3]);
      expect(result?.options.map((entry) => entry.level)).toEqual([1, 2, 3]);
      expect(result?.groups[1].parentOptionId).toBe(result?.options[0].id);
      expect(result?.groups[2].parentOptionId).toBe(result?.options[1].id);
    });

    it('reports MODIFIER_DEPTH_EXCEEDED without descending past level 3', () => {
      const four = group({
        key: undefined,
        options: [{ name: 'x', childGroups: [{ not: 'read' }] }],
      });
      const three = group({
        key: undefined,
        options: [{ name: 'y', childGroups: [four] }],
      });
      const two = group({
        key: undefined,
        options: [{ name: 'z', childGroups: [three] }],
      });
      const { report } = plan(
        withGroup({ options: [{ name: 'w', childGroups: [two] }] }),
      );

      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]).toMatchObject({
        code: 'MODIFIER_DEPTH_EXCEEDED',
      });
      expect(report.errors[0].path).toContain('childGroups');
    });

    it('reuses a root group with the same structural signature, the oldest first', () => {
      const existing = (id: string): ContextRootGroup => ({
        id,
        name: 'punto',
        selectionType: 'ONE',
        minSelect: 1,
        maxSelect: null,
        isRequired: true,
        options: [
          { name: 'BIEN COCIDO', priceDelta: { toString: () => '500.00' } },
          { name: 'medio', priceDelta: { toString: () => '0' } },
        ],
      });
      const { report, plan: result } = plan(withGroup(), {
        context: context({
          rootGroups: [existing('old'), existing('newer')],
        }),
      });

      expect(report.summary).toMatchObject({
        modifierGroupsCreated: 0,
        modifierGroupsReused: 1,
        optionsCreated: 0,
      });
      expect(result?.groups).toHaveLength(0);
      expect(result?.items[0].groupLinks[0].modifierGroupId).toBe('old');
    });

    it('creates a new group and warns when a group with that name and another shape exists', () => {
      const { report } = plan(withGroup(), {
        context: context({
          rootGroups: [
            {
              id: 'other',
              name: 'Punto',
              selectionType: 'MANY',
              minSelect: 0,
              maxSelect: null,
              isRequired: false,
              options: [],
            },
          ],
        }),
      });

      expect(report.summary.modifierGroupsCreated).toBe(1);
      expect(codes(report.warnings)).toContain('MODIFIER_GROUP_SIMILAR_EXISTS');
    });

    it('creates identical file groups once and links them without duplicates', () => {
      const { report, plan: result } = plan(
        documentOf({
          modifierGroups: [group({ key: 'a' }), group({ key: 'b' })],
          categories: [
            category({
              items: [item({ modifierGroups: ['a', 'b', 'a'] })],
            }),
          ],
        }),
      );

      expect(report.summary.modifierGroupsCreated).toBe(1);
      expect(result?.groups).toHaveLength(1);
      expect(result?.items[0].groupLinks).toHaveLength(1);
      expect(
        report.warnings.filter(
          (entry) => entry.code === 'ITEM_GROUP_DUPLICATE',
        ),
      ).toHaveLength(2);
    });

    it('omits unreferenced groups with a warning', () => {
      const { report, plan: result } = plan(
        documentOf({
          modifierGroups: [group()],
          categories: [category()],
        }),
      );

      expect(codes(report.warnings)).toEqual(['MODIFIER_GROUP_UNUSED']);
      expect(result?.groups).toHaveLength(0);
    });

    it('reports unknown and duplicate keys', () => {
      const unknown = plan(
        documentOf({
          categories: [category({ items: [item({ modifierGroups: ['zz'] })] })],
        }),
      );
      const duplicate = plan(
        documentOf({
          modifierGroups: [group({ key: 'a' }), group({ key: 'a' })],
          categories: [category({ items: [item({ modifierGroups: ['a'] })] })],
        }),
      );

      expect(unknown.report.errors[0]).toMatchObject({
        code: 'MODIFIER_GROUP_KEY_UNKNOWN',
        path: 'categories[0].items[0].modifierGroups[0]',
      });
      expect(duplicate.report.errors[0]).toMatchObject({
        code: 'MODIFIER_GROUP_KEY_DUPLICATE',
        path: 'modifierGroups[1].key',
      });
    });

    it('reports an invalid ONE group with max 2 as GROUP_SHAPE_INVALID', () => {
      const { report } = plan(withGroup({ maxSelect: 2 }));

      expect(report.errors[0]).toMatchObject({
        code: 'GROUP_SHAPE_INVALID',
        path: 'modifierGroups[0]',
      });
    });

    it('reports out of range selects and price deltas', () => {
      const select = plan(withGroup({ selectionType: 'MANY', maxSelect: 51 }));
      const delta = plan(
        withGroup({ options: [{ name: 'x', priceDelta: '1.5' }] }),
      );

      expect(select.report.errors[0]).toMatchObject({
        code: 'GROUP_SHAPE_INVALID',
        path: 'modifierGroups[0].maxSelect',
      });
      expect(delta.report.errors[0]).toMatchObject({
        code: 'PRICE_DELTA_INVALID',
        path: 'modifierGroups[0].options[0].priceDelta',
      });
    });

    it('accepts negative price deltas and normalizes them', () => {
      const { plan: result } = plan(
        withGroup({
          selectionType: 'MANY',
          maxSelect: null,
          minSelect: 0,
          options: [
            { name: 'x', priceDelta: '-0' },
            { name: 'y', priceDelta: '-500' },
            { name: 'z', priceDelta: '007' },
          ],
        }),
      );

      expect(result?.options.map((entry) => entry.priceDelta)).toEqual([
        '0',
        '-500',
        '7',
      ]);
    });

    it('summarizes skipped option images in one warning', () => {
      const { report } = plan(
        withGroup({
          options: [
            { name: 'a', imageUrl: 'https://x/y.png' },
            { name: 'b', imageUrl: 'https://x/z.png' },
            { name: 'c', imageUrl: null },
          ],
        }),
      );

      expect(
        report.warnings.find((entry) => entry.code === 'OPTION_IMAGE_SKIPPED'),
      ).toMatchObject({ params: { count: 2 } });
    });
  });

  describe('images, tags and translations', () => {
    it('keeps own bucket images and drops the rest with a warning', () => {
      const { report, plan: result } = plan(
        documentOf({
          categories: [
            category({
              items: [
                item({ name: 'A', imageUrl: IMAGE }),
                item({ name: 'B', imageUrl: 'https://example.com/x.png' }),
                item({
                  name: 'C',
                  imageUrl: `${SUPABASE}/storage/v1/object/public/menu-media/modifier-options/${UUID}/a.webp`,
                }),
              ],
            }),
          ],
        }),
      );

      expect(report.summary).toMatchObject({ imagesKept: 1, imagesDropped: 2 });
      expect(result?.items[0].imageUrl).toBe(IMAGE);
      expect(result?.items[1].imageUrl).toBeNull();
      expect(result?.items[2].imageUrl).toBeNull();
      expect(
        report.warnings.filter(
          (entry) => entry.code === 'IMAGE_URL_NOT_ALLOWED',
        ),
      ).toHaveLength(2);
    });

    it('normalizes locales and keeps the first when two keys collapse to the same one', () => {
      const { report, plan: result } = plan(
        documentOf({
          categories: [
            category({
              items: [
                item({
                  translations: {
                    en: { name: 'Beef' },
                    'en-US': { name: 'Steak' },
                    fr: { name: 'Boeuf' },
                    ES: { name: 'Lomo vetado' },
                  },
                }),
              ],
            }),
          ],
        }),
      );
      const names = result?.translations.map((entry) => [
        entry.locale,
        entry.translatedValue,
      ]);

      expect(names).toEqual([
        ['en', 'Beef'],
        ['es', 'Lomo vetado'],
      ]);
      expect(codes(report.warnings)).toEqual([
        'TRANSLATION_LOCALE_DUPLICATE',
        'TRANSLATION_LOCALE_UNSUPPORTED',
      ]);
    });

    it('treats the tag list case insensitively and drops repeats', () => {
      const { plan: result } = plan(
        documentOf({
          categories: [
            category({
              items: [item({ dietaryTags: ['gluten', 'GLUTEN', 'EGG'] })],
            }),
          ],
        }),
      );

      expect(result?.items[0].dietaryTags).toEqual(['GLUTEN', 'EGG']);
    });
  });

  describe('csv sources', () => {
    const csvContext = context({
      rootGroups: [
        {
          id: 'grp-1',
          name: 'Salsa',
          selectionType: 'ONE',
          minSelect: 0,
          maxSelect: 1,
          isRequired: false,
          options: [],
        },
        {
          id: 'grp-2',
          name: 'Dupe',
          selectionType: 'ONE',
          minSelect: 0,
          maxSelect: 1,
          isRequired: false,
          options: [],
        },
        {
          id: 'grp-3',
          name: 'dupe',
          selectionType: 'ONE',
          minSelect: 0,
          maxSelect: 1,
          isRequired: false,
          options: [],
        },
      ],
    });

    it('reports rows and columns for every field error', () => {
      const { report } = csvPlan(
        [
          'categoria;producto;precio;estacion;etiquetas;modificadores',
          'A;Lomo;12,5;Cocina;;',
          'A;Pisco;;Barra;;',
          'A;Pollo;100;Cocina;FOO;',
          'A;Pez;100;AUD-Inexistente;;',
          `A;${'n'.repeat(121)};100;Cocina;;`,
          'A;Sopa;100;Cocina;;Fantasma',
          'A;Pan;100;Cocina;;Dupe',
        ].join('\r\n'),
        { context: csvContext },
      );
      const located = report.errors.map(
        (entry) => `${entry.code}@${entry.row}:${entry.column}`,
      );

      expect(report.valid).toBe(false);
      expect(located).toEqual([
        'PRICE_INVALID@2:precio',
        'REQUIRED@3:precio',
        'DIETARY_TAG_UNKNOWN@4:etiquetas',
        'STATION_NOT_FOUND@5:estacion',
        'TOO_LONG@6:producto',
        'MODIFIER_GROUP_NOT_FOUND@7:modificadores',
        'MODIFIER_GROUP_AMBIGUOUS@8:modificadores',
      ]);
      expect(report.errors.every((entry) => entry.path === undefined)).toBe(
        true,
      );
    });

    it('derives the item type from the resolved station', () => {
      const { plan: result } = csvPlan(
        [
          'categoria;producto;precio;estacion',
          'A;Pisco;5.900;Barra',
          'A;Lomo;$12.500;Cocina',
        ].join('\r\n'),
        {
          context: context({
            stations: [
              station('st-bar', 'Barra', { stationType: 'BAR' }),
              station('st-kitchen', 'Cocina'),
              station('st-des', 'Postres', { stationType: 'DESSERT' }),
            ],
          }),
        },
      );

      expect(
        result?.items.map((entry) => [entry.itemType, entry.price]),
      ).toEqual([
        ['DRINK', '5900'],
        ['FOOD', '12500'],
      ]);
    });

    it('accepts Chilean price formats and rejects decimals, signs and text', () => {
      const prices: Array<[string, string | null]> = [
        ['9000', '9000'],
        ['9.000', '9000'],
        ['$9.000', '9000'],
        ['$ 9.000', '9000'],
        ['9 000', '9000'],
        ['9\u00a0000', '9000'],
        ['1.234.567', '1234567'],
        ['007', '7'],
        ['9,5', null],
        ['-1', null],
        ['1e3', null],
        ['9.00', null],
        ['abc', null],
        ['1234567890', null],
      ];

      for (const [raw, expected] of prices) {
        const { plan: result, report } = csvPlan(
          `categoria;producto;precio;estacion\r\nA;X;"${raw}";Cocina`,
        );

        if (expected === null) {
          expect(report.errors[0]?.code).toBe('PRICE_INVALID');
        } else {
          expect(result?.items[0].price).toBe(expected);
        }
      }
    });

    it('requires the station or a default when the csv has no station column', () => {
      const text = 'categoria;producto;precio\r\nA;X;1\r\nA;Y;2';
      const without = csvPlan(text);
      const withDefault = csvPlan(text, {
        options: options({ defaultStationId: 'st-bar' }),
      });

      expect(codes(without.report.errors)).toEqual([
        'STATION_REQUIRED',
        'STATION_REQUIRED',
      ]);
      expect(without.report.summary.itemsWithoutStation).toBe(2);
      expect(withDefault.report.valid).toBe(true);
      expect(withDefault.plan?.items[0].itemType).toBe('DRINK');
    });

    it('links existing root groups by name', () => {
      const { report, plan: result } = csvPlan(
        'categoria;producto;precio;estacion;modificadores\r\nA;X;1;Cocina;Salsa|salsa',
        { context: csvContext },
      );

      expect(report.summary.modifierGroupsReused).toBe(1);
      expect(result?.items[0].groupLinks).toEqual([
        { modifierGroupId: 'grp-1', sortOrder: 0 },
      ]);
      expect(codes(report.warnings)).toEqual(['ITEM_GROUP_DUPLICATE']);
    });

    it('keeps csv default name and carries the preliminary issues', () => {
      const { report } = csvPlan(
        'categoria;producto;precio;estacion;color\r\nA;X;1;Cocina;rojo\r\nA;Y;2;Cocina;rojo;sobra',
      );

      expect(report.menuName).toBe('Carta importada');
      expect(report.format).toBe('csv');
      expect(codes(report.errors)).toEqual(['CSV_ROW_COLUMNS']);
      expect(codes(report.warnings)).toContain('CSV_COLUMN_IGNORED');
    });

    it('stops on a csv row limit reported by the parser', () => {
      const parsed = parseCsv('a;b\n'.repeat(2500));

      expect(parsed.limit).toBe('rows');
    });

    it('carries category translations from categoria_en', () => {
      const { plan: result } = csvPlan(
        'categoria;producto;precio;estacion;categoria_en;nombre_en\r\nFondos > Carnes;X;1;Cocina;Mains > Meats;Beef',
      );
      const translated = result?.translations.map((entry) => [
        entry.entityType,
        entry.translatedValue,
      ]);

      expect(translated).toEqual(
        expect.arrayContaining([
          ['MENU_CATEGORY', 'Mains'],
          ['MENU_CATEGORY', 'Meats'],
          ['MENU_ITEM', 'Beef'],
        ]),
      );
    });
  });

  describe('hostile documents', () => {
    const hostile: Array<[string, unknown]> = [
      ['null', null],
      ['number', 42],
      ['string', 'hola'],
      ['array', []],
      ['categories as object', documentOf({ categories: {} })],
      ['categories as string', documentOf({ categories: 'x' })],
      ['category as number', documentOf({ categories: [1, null, 'x', []] })],
      [
        'items as object',
        documentOf({ categories: [category({ items: {} })] }),
      ],
      [
        'children as number',
        documentOf({ categories: [category({ children: 5 })] }),
      ],
      [
        'crossed types',
        documentOf({
          menu: 'x',
          stations: 'x',
          modifierGroups: 7,
          categories: [
            {
              name: 5,
              status: [],
              translations: 'x',
              items: [
                {
                  name: {},
                  price: [],
                  station: 5,
                  itemType: {},
                  dietaryTags: 'x',
                  imageUrl: 5,
                  translations: [],
                  modifierGroups: {},
                },
              ],
              children: [],
            },
          ],
        }),
      ],
      [
        'proto keys',
        JSON.parse(
          '{"__proto__":{"polluted":true},"format":"sazono-menu","version":1,"categories":[{"name":"A","items":[{"name":"x","price":"1","itemType":"FOOD","station":"Cocina","translations":{"__proto__":{"name":"p"},"constructor":{"name":"c"}}}]}]}',
        ),
      ],
      [
        'one mebibyte of strings',
        documentOf({
          categories: [
            category({
              items: [item({ description: 'z'.repeat(1_000_000) })],
            }),
          ],
        }),
      ],
      [
        'groups with nulls',
        documentOf({
          modifierGroups: [
            null,
            1,
            { key: 'a', options: [null, 5, { childGroups: 'x' }] },
          ],
        }),
      ],
    ];

    it.each(hostile)(
      'returns a report without throwing for %s',
      (_label, doc) => {
        const { report, plan: result } = plan(doc);

        expect(typeof report.valid).toBe('boolean');
        expect(Array.isArray(report.errors)).toBe(true);

        if (report.valid) {
          expect(result).not.toBeNull();
        } else {
          expect(result).toBeNull();
        }

        expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
      },
    );

    it('survives deeply nested categories and groups without recursing', () => {
      let deepCategory: Record<string, unknown> = { name: 'leaf' };

      for (let index = 0; index < 5000; index += 1) {
        deepCategory = { name: `c${index}`, children: [deepCategory] };
      }

      let deepOption: Record<string, unknown> = { name: 'o' };

      for (let index = 0; index < 5000; index += 1) {
        deepOption = {
          name: `o${index}`,
          childGroups: [{ name: 'g', options: [deepOption] }],
        };
      }

      const { report } = plan(
        documentOf({
          categories: [deepCategory],
          modifierGroups: [
            {
              key: 'a',
              name: 'g',
              selectionType: 'MANY',
              options: [deepOption],
            },
          ],
        }),
      );

      expect(report.valid).toBe(false);
      expect(codes(report.errors)).toEqual(
        expect.arrayContaining(['CATEGORY_DEPTH_EXCEEDED']),
      );
    });
  });

  describe('catalog consistency', () => {
    it('only emits catalog codes and routes them by severity', () => {
      const { report } = plan(
        documentOf({
          menu: { name: 'M', defaultLanguage: 'pt' },
          categories: [
            category({
              items: [
                item({ price: 'x', imageUrl: 'https://example.com/a.png' }),
              ],
            }),
          ],
        }),
      );

      for (const issue of report.errors) {
        expect(ISSUE_CATALOG[issue.code].severity).toBe('error');
      }

      for (const issue of report.warnings) {
        expect(ISSUE_CATALOG[issue.code].severity).toBe('warning');
      }

      expect(report.totalErrors).toBe(report.errors.length);
      expect(report.totalWarnings).toBe(report.warnings.length);
    });
  });
});
