import { MenuCategoryStatus, PreparationStationStatus } from '@prisma/client';
import { collectPublishIssues } from './menu-publish-check';

type ItemInput = Partial<{
  name: string;
  price: string;
  isAvailable: boolean;
  stationStatus: PreparationStationStatus;
  groups: unknown[];
}>;

const option = (
  id: string,
  isAvailable = true,
  childGroups: unknown[] = [],
) => ({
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
  options: unknown[],
  overrides: Record<string, unknown> = {},
) => ({
  id,
  branchId: 'branch-1',
  name: id,
  selectionType: 'MANY',
  minSelect: 0,
  maxSelect: null,
  isRequired: false,
  sortOrder: 0,
  options,
  ...overrides,
});

const item = ({
  name = 'Plato',
  price = '5000',
  isAvailable = true,
  stationStatus = PreparationStationStatus.ACTIVE,
  groups = [],
}: ItemInput = {}) => ({
  name,
  price: { toString: () => price },
  isAvailable,
  preparationStation: { status: stationStatus },
  modifierGroups: groups.map((modifierGroup) => ({ modifierGroup })),
});

const category = (
  items: unknown[],
  overrides: Record<string, unknown> = {},
) => ({
  id: 'c1',
  parentId: null,
  status: MenuCategoryStatus.ACTIVE,
  items,
  ...overrides,
});

const check = (categories: unknown[]) =>
  collectPublishIssues(
    categories as Parameters<typeof collectPublishIssues>[0],
  );

const codes = (issues: Array<{ code: string }>) =>
  issues.map((issue) => issue.code);

describe('collectPublishIssues', () => {
  it('has no issues for a healthy menu', () => {
    expect(check([category([item()])])).toEqual({ errors: [], warnings: [] });
  });

  it('errors when the menu has no items at all', () => {
    expect(codes(check([category([])]).errors)).toEqual(['NO_ORDERABLE_ITEMS']);
  });

  it('errors when every item is unavailable', () => {
    const result = check([
      category([item({ isAvailable: false }), item({ isAvailable: false })]),
    ]);

    expect(codes(result.errors)).toEqual(['NO_ORDERABLE_ITEMS']);
  });

  it('errors when every item sits on an inactive station and warns for each', () => {
    const result = check([
      category([
        item({ name: 'A', stationStatus: PreparationStationStatus.INACTIVE }),
        item({ name: 'B', stationStatus: PreparationStationStatus.INACTIVE }),
      ]),
    ]);

    expect(codes(result.errors)).toEqual(['NO_ORDERABLE_ITEMS']);
    expect(codes(result.warnings)).toEqual([
      'ITEM_STATION_INACTIVE',
      'ITEM_STATION_INACTIVE',
    ]);
  });

  it('only warns when one item is on an inactive station and another is orderable', () => {
    const result = check([
      category([
        item({ name: 'A' }),
        item({
          name: 'B',
          stationStatus: PreparationStationStatus.INACTIVE,
        }),
      ]),
    ]);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'ITEM_STATION_INACTIVE',
        itemName: 'B',
      }),
    ]);
  });

  it('does not count items in hidden or orphaned categories', () => {
    const result = check([
      category([item()], { status: MenuCategoryStatus.HIDDEN }),
      category([item()], { id: 'c2', parentId: 'missing' }),
    ]);

    expect(codes(result.errors)).toEqual(['NO_ORDERABLE_ITEMS']);
  });

  it('counts items of a nested category under an active parent', () => {
    const result = check([
      category([], { id: 'parent' }),
      category([item()], { id: 'child', parentId: 'parent' }),
    ]);

    expect(result.errors).toEqual([]);
  });

  it('warns for a free item and does not block', () => {
    const result = check([category([item({ price: '0' }), item()])]);

    expect(result.errors).toEqual([]);
    expect(codes(result.warnings)).toEqual(['ITEM_PRICE_ZERO']);
  });

  it.each(['-5', '1.5', '1e+21'])(
    'errors for the invalid price %s even on an unavailable item',
    (price) => {
      const result = check([
        category([item(), item({ name: 'Malo', price, isAvailable: false })]),
      ]);

      expect(result.errors).toEqual([
        expect.objectContaining({
          code: 'ITEM_PRICE_INVALID',
          itemName: 'Malo',
        }),
      ]);
    },
  );

  it('errors when a required group has no options', () => {
    const result = check([
      category([
        item(),
        item({
          name: 'Con salsa',
          groups: [group('salsa', [], { isRequired: true })],
        }),
      ]),
    ]);

    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'ITEM_UNSATISFIABLE_GROUP',
        itemName: 'Con salsa',
        groupName: 'salsa',
      }),
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('errors when minSelect exceeds the number of options', () => {
    const result = check([
      category([
        item(),
        item({
          groups: [group('g', [option('a'), option('b')], { minSelect: 3 })],
        }),
      ]),
    ]);

    expect(codes(result.errors)).toEqual(['ITEM_UNSATISFIABLE_GROUP']);
  });

  it('errors for a single choice group that requires more than one option', () => {
    const result = check([
      category([
        item(),
        item({
          groups: [
            group('g', [option('a'), option('b'), option('c')], {
              selectionType: 'ONE',
              maxSelect: 1,
              minSelect: 2,
            }),
          ],
        }),
      ]),
    ]);

    expect(codes(result.errors)).toEqual(['ITEM_UNSATISFIABLE_GROUP']);
  });

  it('errors for a required group whose maxSelect is zero', () => {
    const result = check([
      category([
        item(),
        item({
          groups: [
            group('g', [option('a')], { isRequired: true, maxSelect: 0 }),
          ],
        }),
      ]),
    ]);

    expect(codes(result.errors)).toEqual(['ITEM_UNSATISFIABLE_GROUP']);
  });

  it('makes an item with only an unsatisfiable group not count as orderable', () => {
    const result = check([
      category([item({ groups: [group('g', [], { isRequired: true })] })]),
    ]);

    expect(codes(result.errors)).toEqual([
      'NO_ORDERABLE_ITEMS',
      'ITEM_UNSATISFIABLE_GROUP',
    ]);
  });

  it('does not block when options are only temporarily sold out', () => {
    const result = check([
      category([
        item({
          groups: [
            group('g', [option('a', false), option('b', false)], {
              isRequired: true,
            }),
          ],
        }),
      ]),
    ]);

    expect(result.errors).toEqual([]);
  });

  it('warns once for an empty optional group shared by several items', () => {
    const shared = group('extras', []);
    const result = check([
      category([
        item({ name: 'A', groups: [shared] }),
        item({ name: 'B', groups: [shared] }),
      ]),
    ]);

    expect(result.errors).toEqual([]);
    expect(codes(result.warnings)).toEqual(['GROUP_EMPTY']);
  });

  it('keeps the existing sub-group warning', () => {
    const result = check([
      category([
        item({
          groups: [
            group('acomp', [
              option('Papas', true, [
                group('Tipo', [option('Fritas', false)], {
                  isRequired: true,
                  selectionType: 'ONE',
                  maxSelect: 1,
                }),
              ]),
            ]),
          ],
        }),
      ]),
    ]);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE',
        optionName: 'Papas',
        groupName: 'Tipo',
      }),
    ]);
  });

  it('never leaves an issue without a Spanish message', () => {
    const result = check([
      category([
        item({ price: '-1' }),
        item({ price: '0', stationStatus: PreparationStationStatus.INACTIVE }),
      ]),
    ]);

    for (const issue of [...result.errors, ...result.warnings]) {
      expect(issue.message.length).toBeGreaterThan(10);
    }
  });
});
