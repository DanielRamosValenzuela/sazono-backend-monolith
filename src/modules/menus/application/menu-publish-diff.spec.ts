import { Prisma } from '@prisma/client';
import { diffMenuPrices, type PublishDiffItem } from './menu-publish-diff';

const item = (
  categoryName: string,
  name: string,
  price: string | number,
): PublishDiffItem => ({
  categoryName,
  name,
  price: new Prisma.Decimal(price),
});

describe('diffMenuPrices', () => {
  it('reports a price change with the visible category and item name', () => {
    expect(
      diffMenuPrices(
        [item('Bebidas', 'Cafe', 2500)],
        [item('Bebidas', 'Cafe', 2800)],
      ),
    ).toEqual({
      priceChangesCount: 1,
      priceChanges: [{ name: 'Bebidas / Cafe', from: '2500', to: '2800' }],
      itemsAdded: 0,
      itemsRemoved: 0,
    });
  });

  it('changes only the item whose category matches when a name repeats', () => {
    const result = diffMenuPrices(
      [item('Bebidas', 'Agua', 1000), item('Ninos', 'Agua', 900)],
      [item('Bebidas', 'Agua', 1000), item('Ninos', 'Agua', 1100)],
    );

    expect(result.priceChanges).toEqual([
      { name: 'Ninos / Agua', from: '900', to: '1100' },
    ]);
    expect(result.priceChangesCount).toBe(1);
  });

  it('matches names without case or surrounding spaces and ignores equal prices written differently', () => {
    const result = diffMenuPrices(
      [item(' bebidas ', 'CAFE ', '2500.00')],
      [item('Bebidas', 'Cafe', '2500')],
    );

    expect(result).toEqual({
      priceChangesCount: 0,
      priceChanges: [],
      itemsAdded: 0,
      itemsRemoved: 0,
    });
  });

  it('caps the list at 30 entries but keeps the real count, sorted by name', () => {
    const names = Array.from({ length: 40 }, (_, index) => `Plato ${index}`);
    const result = diffMenuPrices(
      names.map((name) => item('Fondos', name, 1000)),
      names.map((name) => item('Fondos', name, 1100)),
    );

    expect(result.priceChangesCount).toBe(40);
    expect(result.priceChanges).toHaveLength(30);
    expect(result.priceChanges[0].name).toBe('Fondos / Plato 0');
    expect(result.priceChanges[1].name).toBe('Fondos / Plato 1');
    expect(result.priceChanges[2].name).toBe('Fondos / Plato 10');
  });

  it('counts added and removed items', () => {
    const result = diffMenuPrices(
      [item('Fondos', 'Lomo', 9000), item('Fondos', 'Pollo', 8000)],
      [
        item('Fondos', 'Lomo', 9000),
        item('Postres', 'Flan', 3000),
        item('Postres', 'Helado', 2500),
      ],
    );

    expect(result).toMatchObject({
      priceChangesCount: 0,
      itemsAdded: 2,
      itemsRemoved: 1,
    });
  });

  it('counts a renamed category as removed plus added', () => {
    const result = diffMenuPrices(
      [item('Bebidas', 'Cafe', 2500)],
      [item('Bebidas frias', 'Cafe', 2500)],
    );

    expect(result).toMatchObject({
      priceChangesCount: 0,
      itemsAdded: 1,
      itemsRemoved: 1,
    });
  });

  it('treats a branch without a previous published menu as all added', () => {
    expect(
      diffMenuPrices(
        [],
        [item('Fondos', 'Lomo', 9000), item('Fondos', 'Pollo', 8000)],
      ),
    ).toEqual({
      priceChangesCount: 0,
      priceChanges: [],
      itemsAdded: 2,
      itemsRemoved: 0,
    });
  });

  it('lets the last duplicate win when a key repeats', () => {
    const result = diffMenuPrices(
      [item('Fondos', 'Lomo', 9000)],
      [item('Fondos', 'Lomo', 9500), item('Fondos', 'lomo', 9800)],
    );

    expect(result.priceChanges).toEqual([
      { name: 'Fondos / lomo', from: '9000', to: '9800' },
    ]);
  });

  it('accepts prices that only expose toString', () => {
    expect(
      diffMenuPrices(
        [{ categoryName: 'A', name: 'B', price: { toString: () => '100' } }],
        [{ categoryName: 'A', name: 'B', price: { toString: () => '120' } }],
      ).priceChangesCount,
    ).toBe(1);
  });
});
