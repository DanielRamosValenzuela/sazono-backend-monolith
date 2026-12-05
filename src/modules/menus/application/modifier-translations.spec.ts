import type { ModifierGroupRecord } from './menu-mapper';
import {
  collectModifierEntityIds,
  findModifierTranslations,
} from './modifier-translations';

const option = (
  id: string,
  childGroups: ModifierGroupRecord[] = [],
): ModifierGroupRecord['options'][number] => ({
  id,
  name: id,
  priceDelta: '0',
  isAvailable: true,
  sortOrder: 0,
  imageUrl: null,
  childGroups,
});

const group = (
  id: string,
  options: ModifierGroupRecord['options'],
): ModifierGroupRecord => ({
  id,
  branchId: 'branch-1',
  name: id,
  selectionType: 'ONE',
  minSelect: 1,
  maxSelect: 1,
  isRequired: true,
  sortOrder: 0,
  options,
});

describe('collectModifierEntityIds', () => {
  it('walks three levels of groups and options', () => {
    const tree = group('g1', [
      option('o1', [
        group('g2', [option('o2', [group('g3', [option('o3')])])]),
      ]),
    ]);

    expect(collectModifierEntityIds([tree]).sort()).toEqual(
      ['g1', 'g2', 'g3', 'o1', 'o2', 'o3'].sort(),
    );
  });

  it('does not repeat a group shared by two items', () => {
    const shared = group('g1', [option('o1')]);

    expect(collectModifierEntityIds([shared, shared])).toEqual(['g1', 'o1']);
  });

  it('returns an empty list for no groups', () => {
    expect(collectModifierEntityIds([])).toEqual([]);
  });
});

describe('findModifierTranslations', () => {
  it('does not query when there are no ids', async () => {
    const findMany = jest.fn();

    await expect(
      findModifierTranslations({ translation: { findMany } } as never, []),
    ).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('queries by entity id only', async () => {
    const rows = [
      { entityId: 'g1', locale: 'en', fieldName: 'name', translatedValue: 'X' },
    ];
    const findMany = jest.fn().mockResolvedValue(rows);

    await expect(
      findModifierTranslations({ translation: { findMany } } as never, [
        group('g1', [option('o1')]),
      ]),
    ).resolves.toBe(rows);
    expect(findMany).toHaveBeenCalledWith({
      where: { entityId: { in: ['g1', 'o1'] } },
    });
  });
});
