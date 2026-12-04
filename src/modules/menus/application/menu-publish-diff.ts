import { Prisma } from '@prisma/client';

export const MAX_PRICE_CHANGES = 30;

export type PublishDiffItem = {
  categoryName: string;
  name: string;
  price: { toString(): string };
};

export type MenuPriceChange = { name: string; from: string; to: string };

export type MenuPublishDiff = {
  priceChangesCount: number;
  priceChanges: MenuPriceChange[];
  itemsAdded: number;
  itemsRemoved: number;
};

const keyOf = (item: PublishDiffItem) =>
  `${item.categoryName.trim().toLowerCase()}|${item.name.trim().toLowerCase()}`;

const indexByKey = (items: PublishDiffItem[]) =>
  new Map(items.map((item) => [keyOf(item), item]));

export function diffMenuPrices(
  previous: PublishDiffItem[],
  next: PublishDiffItem[],
): MenuPublishDiff {
  const before = indexByKey(previous);
  const after = indexByKey(next);
  const changes: MenuPriceChange[] = [];
  let itemsAdded = 0;

  for (const [key, item] of after) {
    const old = before.get(key);

    if (!old) {
      itemsAdded += 1;
      continue;
    }

    const from = new Prisma.Decimal(old.price.toString());
    const to = new Prisma.Decimal(item.price.toString());

    if (!from.equals(to)) {
      changes.push({
        name: `${item.categoryName} / ${item.name}`,
        from: from.toString(),
        to: to.toString(),
      });
    }
  }

  const itemsRemoved = [...before.keys()].filter(
    (key) => !after.has(key),
  ).length;

  return {
    priceChangesCount: changes.length,
    priceChanges: changes
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .slice(0, MAX_PRICE_CHANGES),
    itemsAdded,
    itemsRemoved,
  };
}
