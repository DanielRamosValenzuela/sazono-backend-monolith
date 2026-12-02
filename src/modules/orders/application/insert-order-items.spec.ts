import { Prisma } from '@prisma/client';
import { insertOrderItems } from './insert-order-items';
import type { OrderableMenuItem } from './orderable-menu-item-resolver.service';

function item(
  menuItemId: string,
  modifiers: OrderableMenuItem['modifiers'] = [],
): OrderableMenuItem {
  return {
    menuItemId,
    name: `Item ${menuItemId}`,
    price: new Prisma.Decimal(1000),
    menuCategoryId: 'category-1',
    categoryPath: ['Carta'],
    preparationStationId: 'station-1',
    quantity: 1,
    notes: null,
    modifiers,
  };
}

function makeTx() {
  const orderItemCreateMany = jest.fn().mockResolvedValue({ count: 0 });
  const modifierCreateMany = jest.fn().mockResolvedValue({ count: 0 });
  const tx = {
    orderItem: { createMany: orderItemCreateMany },
    orderItemModifier: { createMany: modifierCreateMany },
  } as unknown as Prisma.TransactionClient;

  return { tx, orderItemCreateMany, modifierCreateMany };
}

describe('insertOrderItems', () => {
  it('inserts every line with one statement and keeps the cart order through createdAt', async () => {
    const { tx, orderItemCreateMany, modifierCreateMany } = makeTx();

    const inserted = await insertOrderItems(tx, 'order-1', [
      item('a'),
      item('b'),
      item('c'),
    ]);

    expect(orderItemCreateMany).toHaveBeenCalledTimes(1);
    expect(modifierCreateMany).not.toHaveBeenCalled();

    const rows = orderItemCreateMany.mock.calls[0][0].data as Array<{
      id: string;
      orderId: string;
      menuItemId: string;
      createdAt: Date;
    }>;

    expect(rows.map((row) => row.menuItemId)).toEqual(['a', 'b', 'c']);
    expect(rows.every((row) => row.orderId === 'order-1')).toBe(true);
    expect(inserted.map((line) => line.orderItemId)).toEqual(
      rows.map((row) => row.id),
    );
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);

    const times = rows.map((row) => row.createdAt.getTime());

    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(new Set(times).size).toBe(3);
  });

  it('flattens the modifiers of all lines into one statement with their parent order item and tree links', async () => {
    const { tx, orderItemCreateMany, modifierCreateMany } = makeTx();
    const tree = [
      {
        modifierOptionId: 'opt-child',
        parentModifierOptionId: 'opt-root',
        depth: 2,
        path: ['Papas', 'Duquesa'],
        name: 'Duquesa',
        priceDelta: new Prisma.Decimal(800),
      },
      {
        modifierOptionId: 'opt-root',
        parentModifierOptionId: null,
        depth: 1,
        path: ['Papas'],
        name: 'Papas',
        priceDelta: new Prisma.Decimal(1500),
      },
    ];

    const inserted = await insertOrderItems(tx, 'order-1', [
      item('a', tree),
      item('b'),
      item('c', tree),
    ]);

    expect(orderItemCreateMany).toHaveBeenCalledTimes(1);
    expect(modifierCreateMany).toHaveBeenCalledTimes(1);

    const rows = modifierCreateMany.mock.calls[0][0].data as Array<{
      id: string;
      orderItemId: string;
      modifierOptionId: string;
      parentOrderItemModifierId: string | null;
      depth: number;
    }>;

    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.orderItemId)).toEqual([
      inserted[0].orderItemId,
      inserted[0].orderItemId,
      inserted[2].orderItemId,
      inserted[2].orderItemId,
    ]);
    expect(rows.map((row) => row.depth)).toEqual([1, 2, 1, 2]);

    for (const [rootIndex, childIndex] of [
      [0, 1],
      [2, 3],
    ]) {
      expect(rows[rootIndex].parentOrderItemModifierId).toBeNull();
      expect(rows[childIndex].parentOrderItemModifierId).toBe(
        rows[rootIndex].id,
      );
    }

    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
  });
});
