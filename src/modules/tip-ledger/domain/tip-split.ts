import { Prisma } from '@prisma/client';

export type TipWeight = { staffUserId: string; weight: Prisma.Decimal };

export type TipShare = { staffUserId: string; amount: Prisma.Decimal };

export function splitTip(
  total: Prisma.Decimal,
  weights: TipWeight[],
): TipShare[] {
  const unitsPerWhole = total.isInteger() ? 1 : 100;
  const units = total.mul(unitsPerWhole);
  const weightSum = weights.reduce(
    (sum, item) => sum.add(item.weight),
    new Prisma.Decimal(0),
  );
  const shares = weights.map(({ staffUserId, weight }) => {
    const scaled = units.mul(weight);

    return {
      staffUserId,
      units: scaled.divToInt(weightSum),
      remainder: scaled.mod(weightSum),
    };
  });
  const left = shares.reduce((rest, share) => rest.sub(share.units), units);

  [...shares]
    .sort(
      (a, b) =>
        b.remainder.comparedTo(a.remainder) ||
        a.staffUserId.localeCompare(b.staffUserId),
    )
    .slice(0, left.toNumber())
    .forEach((share) => {
      share.units = share.units.add(1);
    });

  return shares.map((share) => ({
    staffUserId: share.staffUserId,
    amount: share.units.div(unitsPerWhole),
  }));
}
