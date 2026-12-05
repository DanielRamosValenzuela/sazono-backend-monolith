import { Prisma } from '@prisma/client';

export const DINER_SPLIT_MIN_SHARE = 500;
export const DINER_SPLIT_MAX_PEOPLE = 10;
export const DINER_SPLIT_MAX_PER_BILL = 30;

export type SplitLineAmounts = {
  quantity: number;
  totalPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  reservedQuantity: number;
  reservedAmount: Prisma.Decimal;
};

export type LineAvailability = {
  availableQuantity: number;
  availableAmount: Prisma.Decimal;
};

const ZERO = new Prisma.Decimal(0);

export function allocateEqualShares(
  remaining: Prisma.Decimal,
  people: number,
): Prisma.Decimal[] {
  if (!Number.isInteger(people) || people < 1) {
    throw new RangeError('people must be a positive integer');
  }

  if (remaining.lte(0)) {
    throw new RangeError('remaining must be greater than zero');
  }

  const whole = remaining.floor();
  const base = whole.div(people).floor();
  const extra = whole.sub(base.mul(people)).toNumber();
  const shares = Array.from({ length: people }, (_, index) =>
    index < extra ? base.add(1) : base,
  );
  const others = shares
    .slice(0, -1)
    .reduce((total, share) => total.add(share), ZERO);

  shares[people - 1] = remaining.sub(others);

  return shares;
}

function netAmount(line: SplitLineAmounts): Prisma.Decimal {
  return Prisma.Decimal.max(line.totalPrice.sub(line.discountAmount), ZERO);
}

export function lineAvailability(line: SplitLineAmounts): LineAvailability {
  return {
    availableQuantity: Math.max(0, line.quantity - line.reservedQuantity),
    availableAmount: Prisma.Decimal.max(
      netAmount(line).sub(line.reservedAmount),
      ZERO,
    ),
  };
}

export function priceLineSelection(
  line: SplitLineAmounts,
  selectedQuantity: number,
): Prisma.Decimal {
  const { availableQuantity, availableAmount } = lineAvailability(line);

  if (
    !Number.isInteger(selectedQuantity) ||
    selectedQuantity < 1 ||
    selectedQuantity > availableQuantity
  ) {
    throw new RangeError('selectedQuantity is outside the available range');
  }

  if (selectedQuantity === availableQuantity) {
    return availableAmount;
  }

  return Prisma.Decimal.min(
    netAmount(line).mul(selectedQuantity).div(line.quantity).floor(),
    availableAmount,
  );
}

export function buildAmountByQuantity(line: SplitLineAmounts): string[] {
  const { availableQuantity } = lineAvailability(line);

  return Array.from({ length: availableQuantity }, (_, index) =>
    priceLineSelection(line, index + 1).toString(),
  );
}
