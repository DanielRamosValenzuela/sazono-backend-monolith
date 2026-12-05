import { groupSignature } from './menu-group-signature';

const group = (overrides: Record<string, unknown> = {}) => ({
  name: 'Acompañamiento',
  selectionType: 'ONE',
  minSelect: 1,
  maxSelect: 1,
  isRequired: true,
  options: [
    { name: 'Papas', priceDelta: '0' },
    { name: 'Ensalada', priceDelta: '500' },
  ],
  ...overrides,
});

describe('groupSignature', () => {
  it('ignores option order, case, availability and images', () => {
    const left = group();
    const right = group({
      name: ' ACOMPAÑAMIENTO ',
      options: [
        {
          name: 'ensalada',
          priceDelta: '500',
          isAvailable: false,
          imageUrl: 'x',
        },
        { name: 'PAPAS', priceDelta: '0' },
      ],
    });

    expect(groupSignature(left)).toBe(groupSignature(right));
  });

  it('differs with another price delta, minimum or an extra sub group', () => {
    const base = groupSignature(group());

    expect(
      groupSignature(
        group({
          options: [
            { name: 'Papas', priceDelta: '100' },
            { name: 'Ensalada', priceDelta: '500' },
          ],
        }),
      ),
    ).not.toBe(base);
    expect(groupSignature(group({ minSelect: 0 }))).not.toBe(base);
    expect(
      groupSignature(
        group({
          options: [
            {
              name: 'Papas',
              priceDelta: '0',
              childGroups: [group({ name: 'Salsa' })],
            },
            { name: 'Ensalada', priceDelta: '500' },
          ],
        }),
      ),
    ).not.toBe(base);
  });

  it('treats a ONE group with null max as equal to max 1', () => {
    expect(groupSignature(group({ maxSelect: null }))).toBe(
      groupSignature(group({ maxSelect: 1 })),
    );
  });

  it('does not collide on separators inside names', () => {
    const left = group({
      options: [{ name: 'a|b', priceDelta: '0' }],
    });
    const right = group({
      options: [
        { name: 'a', priceDelta: '0' },
        { name: 'b', priceDelta: '0' },
      ],
    });

    expect(groupSignature(left)).not.toBe(groupSignature(right));
  });

  it('normalizes -0 and leading zeros in price deltas', () => {
    const left = group({ options: [{ name: 'A', priceDelta: '-0' }] });
    const middle = group({ options: [{ name: 'A', priceDelta: '0' }] });
    const right = group({ options: [{ name: 'A', priceDelta: '007' }] });
    const seven = group({ options: [{ name: 'A', priceDelta: 7 }] });

    expect(groupSignature(left)).toBe(groupSignature(middle));
    expect(groupSignature(right)).toBe(groupSignature(seven));
  });

  it('accepts decimal-like objects from the database', () => {
    const fromDb = group({
      options: [
        { name: 'Papas', priceDelta: { toString: () => '0' } },
        { name: 'Ensalada', priceDelta: { toString: () => '500.00' } },
      ],
    });

    expect(groupSignature(fromDb)).toBe(groupSignature(group()));
  });
});
