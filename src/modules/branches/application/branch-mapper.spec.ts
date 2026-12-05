import { BranchStatus, type Branch, type BranchSettings } from '@prisma/client';
import { mapBranchToResponse } from './branch-mapper';

const branch = (
  settings: Partial<BranchSettings> | null,
): Branch & {
  settings: BranchSettings | null;
} =>
  ({
    id: 'branch-1',
    restaurantId: 'restaurant-1',
    name: 'Providencia',
    address: null,
    status: BranchStatus.ACTIVE,
    settings: settings as BranchSettings | null,
  }) as Branch & { settings: BranchSettings | null };

const weekday = [
  { day: 1, open: '08:00', close: '20:00' },
  { day: 2, open: '08:00', close: '20:00' },
];

describe('mapBranchToResponse openingHours', () => {
  it('returns the stored schedule normalized and sorted', () => {
    const result = mapBranchToResponse(
      branch({ openingHours: [weekday[1], weekday[0]] }),
    );

    expect(result.settings.openingHours).toEqual(weekday);
  });

  it('keeps the key with null when the column is null', () => {
    const result = mapBranchToResponse(branch({ openingHours: null }));

    expect(result.settings).toHaveProperty('openingHours', null);
  });

  it('keeps the key with null when the branch has no settings row', () => {
    const result = mapBranchToResponse(branch(null));

    expect(result.settings).toHaveProperty('openingHours', null);
    expect(JSON.parse(JSON.stringify(result)).settings.openingHours).toBeNull();
  });

  it.each([
    ['a string', 'abierto'],
    ['an object', { day: 1 }],
    ['an empty list', []],
    ['a list with a bad time', [{ day: 1, open: '8:00', close: '20:00' }]],
    [
      'overlapping windows',
      [
        { day: 1, open: '08:00', close: '14:00' },
        { day: 1, open: '13:00', close: '18:00' },
      ],
    ],
  ])(
    'returns null for corrupt data (%s) instead of throwing',
    (_label, raw) => {
      const result = mapBranchToResponse(branch({ openingHours: raw }));

      expect(result.settings.openingHours).toBeNull();
    },
  );
});
