import { Prisma } from '@prisma/client';
import { splitTip } from './tip-split';

const d = (value: number | string) => new Prisma.Decimal(value);

const split = (total: string, weights: Array<[string, number | string]>) =>
  splitTip(
    d(total),
    weights.map(([staffUserId, weight]) => ({
      staffUserId,
      weight: d(weight),
    })),
  ).map((share) => [share.staffUserId, share.amount.toString()]);

describe('splitTip', () => {
  it('hands the whole unit remainder out one by one in a stable order', () => {
    expect(
      split('1000', [
        ['c', 1],
        ['a', 1],
        ['b', 1],
      ]),
    ).toEqual([
      ['c', '333'],
      ['a', '334'],
      ['b', '333'],
    ]);
  });

  it('uses cents only when the total has cents', () => {
    expect(
      split('10.01', [
        ['a', 1],
        ['b', 1],
      ]),
    ).toEqual([
      ['a', '5.01'],
      ['b', '5'],
    ]);
  });

  it('splits in proportion to the percents of the selected members', () => {
    expect(
      split('900', [
        ['a', 50],
        ['b', '25'],
      ]),
    ).toEqual([
      ['a', '600'],
      ['b', '300'],
    ]);
  });

  it('always adds up to the total', () => {
    const shares = splitTip(d('99999.99'), [
      { staffUserId: 'a', weight: d('33.33') },
      { staffUserId: 'b', weight: d('33.33') },
      { staffUserId: 'c', weight: d('33.34') },
    ]);

    expect(
      shares.reduce((sum, share) => sum.add(share.amount), d(0)).toString(),
    ).toBe('99999.99');
  });
});
