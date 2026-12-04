import { Prisma } from '@prisma/client';
import {
  buildTransferDocument,
  type ExportCategory,
  type ExportGroup,
  type ExportItem,
} from './menu-export-builder';

const group = (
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

const item = (id: string, overrides: Partial<ExportItem> = {}): ExportItem => ({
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

const category = (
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

const build = (
  categories: ExportCategory[],
  translations: Array<{
    entityId: string;
    locale: string;
    fieldName: string;
    translatedValue: string;
  }> = [],
) =>
  buildTransferDocument({
    menu: { name: 'Carta verano', defaultLanguage: 'es', categories },
    branchName: 'Central',
    translations,
    exportedAt: new Date('2026-12-04T10:00:00.000Z'),
  });

describe('buildTransferDocument', () => {
  it('builds the envelope and converts decimals to whole number strings', () => {
    const document = build([category('c1', { items: [item('i1')] })]);

    expect(document).toMatchObject({
      format: 'sazono-menu',
      version: 1,
      exportedAt: '2026-12-04T10:00:00.000Z',
      source: { branchName: 'Central', menuName: 'Carta verano' },
      menu: { name: 'Carta verano', defaultLanguage: 'es' },
    });
    expect(document.categories[0].items[0].price).toBe('9000');
  });

  it('nests categories from parentId and drops unreachable ones', () => {
    const document = build([
      category('root', { sortOrder: 0 }),
      category('child', { parentId: 'root', items: [item('i1')] }),
      category('grandchild', { parentId: 'child' }),
      category('orphan', { parentId: 'missing' }),
    ]);

    expect(document.categories).toHaveLength(1);
    expect(document.categories[0].children[0].name).toBe('Cat child');
    expect(document.categories[0].children[0].children[0].name).toBe(
      'Cat grandchild',
    );
  });

  it('orders by sortOrder, then name, then id so ties are deterministic', () => {
    const document = build([
      category('c1', {
        items: [
          item('z', { name: 'Mismo', sortOrder: 1 }),
          item('b', { name: 'Mismo', sortOrder: 0 }),
          item('a', { name: 'Mismo', sortOrder: 0 }),
          item('m', { name: 'Alfa', sortOrder: 0 }),
        ],
      }),
    ]);
    const reversed = build([
      category('c1', {
        items: [
          item('m', { name: 'Alfa', sortOrder: 0 }),
          item('a', { name: 'Mismo', sortOrder: 0 }),
          item('b', { name: 'Mismo', sortOrder: 0 }),
          item('z', { name: 'Mismo', sortOrder: 1 }),
        ],
      }),
    ]);

    expect(document.categories[0].items.map((entry) => entry.name)).toEqual([
      'Alfa',
      'Mismo',
      'Mismo',
      'Mismo',
    ]);
    expect(JSON.stringify(document.categories)).toBe(
      JSON.stringify(reversed.categories),
    );
  });

  it('reuses one key per shared root group and keeps link order', () => {
    const shared = group('g-shared', { name: 'Punto' });
    const other = group('g-other', { name: 'Salsa' });
    const document = build([
      category('c1', {
        items: [
          item('i1', {
            modifierGroups: [
              { sortOrder: 1, modifierGroup: other },
              { sortOrder: 0, modifierGroup: shared },
            ],
          }),
          item('i2', {
            sortOrder: 1,
            modifierGroups: [{ sortOrder: 0, modifierGroup: shared }],
          }),
        ],
      }),
    ]);

    expect(document.modifierGroups.map((entry) => entry.key)).toEqual([
      'g1',
      'g2',
    ]);
    expect(document.modifierGroups[0].name).toBe('Punto');
    expect(document.categories[0].items[0].modifierGroups).toEqual([
      'g1',
      'g2',
    ]);
    expect(document.categories[0].items[1].modifierGroups).toEqual(['g1']);
  });

  it('exports three levels of groups with ordered options and no keys on children', () => {
    const leaf = group('leaf', {
      name: 'Hoja',
      options: [
        {
          id: 'o-leaf',
          name: 'Hoja 1',
          priceDelta: '300',
          isAvailable: true,
          sortOrder: 0,
          imageUrl: null,
        },
      ],
    });
    const mid = group('mid', {
      name: 'Medio',
      options: [
        {
          id: 'o-mid',
          name: 'Medio 1',
          priceDelta: '200',
          isAvailable: true,
          sortOrder: 0,
          imageUrl: null,
          childGroups: [leaf],
        },
      ],
    });
    const root = group('root', {
      options: [
        {
          id: 'o-b',
          name: 'B',
          priceDelta: new Prisma.Decimal('0'),
          isAvailable: false,
          sortOrder: 1,
          imageUrl: 'https://x/y.png',
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 'o-a',
          name: 'A',
          priceDelta: new Prisma.Decimal('-500'),
          isAvailable: true,
          sortOrder: 0,
          imageUrl: null,
          childGroups: [mid],
        },
      ],
    });
    const document = build([
      category('c1', {
        items: [
          item('i1', {
            modifierGroups: [{ sortOrder: 0, modifierGroup: root }],
          }),
        ],
      }),
    ]);
    const exported = document.modifierGroups[0];

    expect(exported.options.map((option) => option.name)).toEqual(['A', 'B']);
    expect(exported.options[0].priceDelta).toBe('-500');
    expect(exported.options[1].isAvailable).toBe(false);
    expect(exported.options[0].childGroups[0].key).toBeUndefined();
    expect(
      exported.options[0].childGroups[0].options[0].childGroups[0].options[0]
        .name,
    ).toBe('Hoja 1');
  });

  it('groups es and en translations and ignores other locales', () => {
    const document = build(
      [category('c1', { items: [item('i1')] })],
      [
        {
          entityId: 'c1',
          locale: 'en',
          fieldName: 'name',
          translatedValue: 'Mains',
        },
        {
          entityId: 'i1',
          locale: 'en',
          fieldName: 'name',
          translatedValue: 'Beef',
        },
        {
          entityId: 'i1',
          locale: 'en',
          fieldName: 'description',
          translatedValue: 'Tasty',
        },
        {
          entityId: 'i1',
          locale: 'es',
          fieldName: 'name',
          translatedValue: 'Lomo',
        },
        {
          entityId: 'i1',
          locale: 'fr',
          fieldName: 'name',
          translatedValue: 'Boeuf',
        },
      ],
    );

    expect(document.categories[0].translations).toEqual({
      en: { name: 'Mains' },
    });
    expect(document.categories[0].items[0].translations).toEqual({
      en: { name: 'Beef', description: 'Tasty' },
      es: { name: 'Lomo', description: null },
    });
  });

  it('lists only used stations and picks the first image by sortOrder', () => {
    const document = build([
      category('c1', {
        items: [
          item('i1', {
            media: [
              { id: 'm2', url: 'second', sortOrder: 1 },
              { id: 'm1', url: 'first', sortOrder: 0 },
            ],
          }),
          item('i2', {
            sortOrder: 1,
            preparationStation: { name: 'Barra', stationType: 'BAR' },
          }),
        ],
      }),
    ]);

    expect(document.stations).toEqual([
      { name: 'Cocina', stationType: 'KITCHEN' },
      { name: 'Barra', stationType: 'BAR' },
    ]);
    expect(document.categories[0].items[0].imageUrl).toBe('first');
    expect(document.categories[0].items[1].imageUrl).toBeNull();
  });

  it('never leaks ids or sort orders', () => {
    const document = build(
      [
        category('8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2', {
          name: 'Fondos',
          items: [
            item('3c59dc04-8f8b-4b1f-9c3e-5a2b0a5b6c7d', {
              name: 'Lomo',
              sortOrder: 5,
            }),
          ],
        }),
      ],
      [],
    );
    const text = JSON.stringify(document);

    expect(text).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
    );
    expect(text).not.toContain('sortOrder');
  });

  it('falls back to es for unknown default languages', () => {
    const document = buildTransferDocument({
      menu: { name: 'M', defaultLanguage: 'pt', categories: [] },
      branchName: 'B',
      translations: [],
      exportedAt: new Date(0),
    });

    expect(document.menu.defaultLanguage).toBe('es');
  });
});
