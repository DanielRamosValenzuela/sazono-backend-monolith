import { Prisma } from '@prisma/client';
import {
  allocateEqualShares,
  buildAmountByQuantity,
  lineAvailability,
  priceLineSelection,
  type SplitLineAmounts,
} from './bill-split-allocation';

const d = (value: number | string) => new Prisma.Decimal(value);

const sum = (values: Prisma.Decimal[]) =>
  values.reduce((total, value) => total.add(value), d(0));

const line = (overrides: Partial<SplitLineAmounts> = {}): SplitLineAmounts => ({
  quantity: 3,
  totalPrice: d(10000),
  discountAmount: d(0),
  reservedQuantity: 0,
  reservedAmount: d(0),
  ...overrides,
});

describe('allocateEqualShares', () => {
  it('gives the first shares the extra peso', () => {
    expect(allocateEqualShares(d(10000), 3).map(String)).toEqual([
      '3334',
      '3333',
      '3333',
    ]);
  });

  it('splits evenly when the balance is divisible', () => {
    expect(allocateEqualShares(d(1000), 10).map(String)).toEqual(
      Array.from({ length: 10 }, () => '100'),
    );
  });

  it('lets the last share absorb a fractional balance', () => {
    const shares = allocateEqualShares(d('7799.50'), 2);

    expect(shares.map(String)).toEqual(['3900', '3899.5']);
    expect(sum(shares).equals(d('7799.50'))).toBe(true);
  });

  it('adds up exactly for 200 seeded balance and people pairs', () => {
    let seed = 12345;
    const next = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;

      return seed % limit;
    };

    for (let index = 0; index < 200; index += 1) {
      const people = 2 + next(9);
      const remaining = d(500 * people + next(200000)).add(
        index % 4 === 0 ? d('0.50') : d(0),
      );
      const shares = allocateEqualShares(remaining, people);
      const base = remaining.div(people).floor();

      expect(shares).toHaveLength(people);
      expect(sum(shares).equals(remaining)).toBe(true);
      expect(shares.every((share) => share.gte(base))).toBe(true);
    }
  });

  it('rejects invalid input', () => {
    expect(() => allocateEqualShares(d(1000), 0)).toThrow(RangeError);
    expect(() => allocateEqualShares(d(1000), 2.5)).toThrow(RangeError);
    expect(() => allocateEqualShares(d(0), 2)).toThrow(RangeError);
  });
});

describe('lineAvailability', () => {
  it('uses the net amount and the free quantity', () => {
    expect(
      lineAvailability(line({ discountAmount: d(1000), reservedQuantity: 1 })),
    ).toEqual({ availableQuantity: 2, availableAmount: d(9000) });
  });

  it('never goes below zero when a later discount leaves the net under the reserved amount', () => {
    const result = lineAvailability(
      line({
        quantity: 2,
        totalPrice: d(10000),
        discountAmount: d(8000),
        reservedQuantity: 1,
        reservedAmount: d(5000),
      }),
    );

    expect(result.availableAmount.equals(0)).toBe(true);
    expect(result.availableQuantity).toBe(1);
  });

  it('reports a fully reserved line as unavailable', () => {
    expect(
      lineAvailability(line({ reservedQuantity: 3, reservedAmount: d(10000) })),
    ).toEqual({ availableQuantity: 0, availableAmount: d(0) });
  });
});

describe('priceLineSelection', () => {
  it('prices partial selections by floor of the proportional net', () => {
    expect(priceLineSelection(line(), 1).equals(3333)).toBe(true);
    expect(priceLineSelection(line(), 2).equals(6666)).toBe(true);
  });

  it('gives the last unit the exact remainder', () => {
    expect(priceLineSelection(line(), 3).equals(10000)).toBe(true);
  });

  it('sums to the net across successive reservations of one unit', () => {
    let reservedQuantity = 0;
    let reservedAmount = d(0);
    const charged: Prisma.Decimal[] = [];

    for (let step = 0; step < 3; step += 1) {
      const price = priceLineSelection(
        line({ reservedQuantity, reservedAmount }),
        1,
      );

      charged.push(price);
      reservedQuantity += 1;
      reservedAmount = reservedAmount.add(price);
    }

    expect(charged.map(String)).toEqual(['3333', '3333', '3334']);
    expect(sum(charged).equals(10000)).toBe(true);
  });

  it('handles a single unit', () => {
    expect(
      priceLineSelection(line({ quantity: 1, totalPrice: d(4990) }), 1).equals(
        4990,
      ),
    ).toBe(true);
  });

  it('rejects quantities outside the available range', () => {
    expect(() => priceLineSelection(line(), 0)).toThrow(RangeError);
    expect(() => priceLineSelection(line(), 4)).toThrow(RangeError);
    expect(() => priceLineSelection(line(), 1.5)).toThrow(RangeError);
    expect(() =>
      priceLineSelection(
        line({ reservedQuantity: 3, reservedAmount: d(10000) }),
        1,
      ),
    ).toThrow(RangeError);
  });

  it('caps a partial selection by the available amount', () => {
    const capped = line({
      quantity: 3,
      totalPrice: d(9000),
      reservedQuantity: 1,
      reservedAmount: d(8500),
    });

    expect(priceLineSelection(capped, 1).equals(500)).toBe(true);
  });
});

describe('buildAmountByQuantity', () => {
  it('lists the amount of choosing 1..available units as strings', () => {
    expect(buildAmountByQuantity(line())).toEqual(['3333', '6666', '10000']);
  });

  it('is empty for a fully reserved line', () => {
    expect(
      buildAmountByQuantity(
        line({ reservedQuantity: 3, reservedAmount: d(10000) }),
      ),
    ).toEqual([]);
  });
});
