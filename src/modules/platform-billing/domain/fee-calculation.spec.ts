import { Prisma } from '@prisma/client';
import {
  computeFee,
  foldCarryOver,
  isPeriod,
  periodBounds,
  shiftPeriod,
  type FrozenPeriodFigures,
  type LivePeriodFigures,
} from './fee-calculation';

const D = (value: number | string): Prisma.Decimal => new Prisma.Decimal(value);

const base = {
  gross: D(0),
  refunds: D(0),
  discounts: D(0),
  carryOverIn: D(0),
  feeBps: 100,
};

describe('computeFee', () => {
  it('applies feeBps over net sales', () => {
    const result = computeFee({ ...base, gross: D(1_000_000) });

    expect(result.netSales.toString()).toBe('1000000');
    expect(result.feeAmount.toString()).toBe('10000');
    expect(result.carryOverOut.toString()).toBe('0');
  });

  it('rounds half up to integer CLP', () => {
    expect(computeFee({ ...base, gross: D(150) }).feeAmount.toString()).toBe(
      '2',
    );
    expect(computeFee({ ...base, gross: D(149) }).feeAmount.toString()).toBe(
      '1',
    );
    expect(computeFee({ ...base, gross: D(50) }).feeAmount.toString()).toBe(
      '1',
    );
    expect(computeFee({ ...base, gross: D(49) }).feeAmount.toString()).toBe(
      '0',
    );
  });

  it('subtracts refunds and ignores informational discounts', () => {
    const result = computeFee({
      ...base,
      gross: D(100_000),
      refunds: D(30_000),
      discounts: D(10_000),
    });

    expect(result.netSales.toString()).toBe('70000');
    expect(result.feeAmount.toString()).toBe('700');
  });

  it('charges zero and carries a negative base to the next month', () => {
    const result = computeFee({
      ...base,
      gross: D(10_000),
      refunds: D(25_000),
    });

    expect(result.netSales.toString()).toBe('-15000');
    expect(result.feeAmount.toString()).toBe('0');
    expect(result.carryOverOut.toString()).toBe('-15000');
  });

  it('consumes the carry over of the previous month', () => {
    const result = computeFee({
      ...base,
      gross: D(100_000),
      carryOverIn: D(-15_000),
    });

    expect(result.netSales.toString()).toBe('85000');
    expect(result.feeAmount.toString()).toBe('850');
    expect(result.carryOverOut.toString()).toBe('0');
  });

  it('uses the restaurant fee bps', () => {
    expect(
      computeFee({
        ...base,
        gross: D(200_000),
        feeBps: 250,
      }).feeAmount.toString(),
    ).toBe('5000');
  });

  it('excludes tips because gross only receives consumption', () => {
    const payment = D(11_000);
    const tip = D(1_000);
    const result = computeFee({ ...base, gross: payment.minus(tip) });

    expect(result.feeAmount.toString()).toBe('100');
  });

  it('lets refunds from earlier months reduce this month', () => {
    const result = computeFee({
      ...base,
      gross: D(50_000),
      refunds: D(80_000),
    });

    expect(result.netSales.toString()).toBe('-30000');
    expect(result.feeAmount.toString()).toBe('0');
  });
});

describe('periods', () => {
  it('validates the YYYY-MM format', () => {
    expect(isPeriod('2026-09')).toBe(true);
    expect(isPeriod('2026-13')).toBe(false);
    expect(isPeriod('2026-9')).toBe(false);
    expect(isPeriod('2026-09-01')).toBe(false);
  });

  it('shifts across years', () => {
    expect(shiftPeriod('2026-01', -1)).toBe('2025-12');
    expect(shiftPeriod('2026-12', 1)).toBe('2027-01');
  });

  it('builds half-open bounds in the restaurant timezone', () => {
    const { start, end } = periodBounds('2026-09', 'America/Santiago');

    expect(start.toISOString()).toBe('2026-09-01T04:00:00.000Z');
    expect(end.toISOString()).toBe('2026-10-01T03:00:00.000Z');
  });

  it('keeps 23:30 of the last local day inside the month although UTC is next month', () => {
    const { start, end } = periodBounds('2026-09', 'America/Santiago');
    const lastNight = new Date('2026-10-01T02:30:00.000Z');

    expect(lastNight.getUTCMonth()).toBe(9);
    expect(lastNight >= start && lastNight < end).toBe(true);
    expect(new Date('2026-10-01T03:00:00.000Z') < end).toBe(false);
  });

  it('puts local midnight of day 1 in the new month', () => {
    const { start } = periodBounds('2026-09', 'America/Santiago');

    expect(new Date('2026-09-01T03:59:59.999Z') < start).toBe(true);
    expect(new Date('2026-09-01T04:00:00.000Z') >= start).toBe(true);
  });
});

describe('foldCarryOver', () => {
  const PERIOD = '2026-10';
  const periods = Array.from({ length: 12 }, (_, index) =>
    shiftPeriod(PERIOD, index - 12),
  );
  const fold = (
    frozen: Record<string, FrozenPeriodFigures> = {},
    live: Record<string, LivePeriodFigures> = {},
  ): string =>
    foldCarryOver({
      periods,
      frozen: new Map(Object.entries(frozen)),
      live: new Map(Object.entries(live)),
      feeBps: 100,
    }).toString();
  const loss = (refunds: number): LivePeriodFigures => ({
    gross: D(0),
    refunds: D(refunds),
  });

  it('is zero without history', () => {
    expect(fold()).toBe('0');
  });

  it('carries a negative previous month', () => {
    expect(fold({}, { '2026-09': loss(30_000) })).toBe('-30000');
  });

  it('keeps the debt when a later month does not cover it', () => {
    expect(
      fold(
        {},
        {
          '2026-08': loss(50_000),
          '2026-09': { gross: D(10_000), refunds: D(0) },
        },
      ),
    ).toBe('-40000');
  });

  it('clears the debt once a month covers it', () => {
    expect(
      fold(
        {},
        {
          '2026-08': loss(50_000),
          '2026-09': { gross: D(80_000), refunds: D(0) },
        },
      ),
    ).toBe('0');
  });

  it('resets the chain to the netSales of a frozen negative statement', () => {
    expect(
      fold(
        { '2026-08': { status: 'ISSUED', netSales: D(-7_000) } },
        { '2026-07': loss(900_000) },
      ),
    ).toBe('-7000');
  });

  it('resets the chain to zero on a frozen VOID statement', () => {
    expect(
      fold(
        { '2026-08': { status: 'VOID', netSales: D(-7_000) } },
        { '2026-07': loss(900_000) },
      ),
    ).toBe('0');
  });

  it('computes a DRAFT stored row live instead of trusting it', () => {
    expect(
      fold(
        { '2026-09': { status: 'DRAFT', netSales: D(-1) } },
        { '2026-09': loss(20_000) },
      ),
    ).toBe('-20000');
  });

  it('ignores months older than the 12 month window', () => {
    expect(fold({}, { '2025-09': loss(500_000) })).toBe('0');
    expect(fold({}, { '2025-10': loss(500_000) })).toBe('-500000');
  });

  it('matches the previous recursive implementation on random histories', () => {
    let seed = 20261203;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const statuses = ['ISSUED', 'PAID', 'WAIVED', 'VOID', 'DRAFT'] as const;
    const recursive = (
      period: string,
      depth: number,
      frozen: Map<string, FrozenPeriodFigures>,
      live: Map<string, LivePeriodFigures>,
    ): Prisma.Decimal => {
      if (depth >= 12) {
        return D(0);
      }

      const previous = shiftPeriod(period, -1);
      const row = frozen.get(previous);

      if (row && row.status !== 'DRAFT') {
        return row.status !== 'VOID' && row.netSales.isNegative()
          ? row.netSales
          : D(0);
      }

      const figures = live.get(previous);

      return computeFee({
        gross: figures?.gross ?? D(0),
        refunds: figures?.refunds ?? D(0),
        discounts: D(0),
        carryOverIn: recursive(previous, depth + 1, frozen, live),
        feeBps: 100,
      }).carryOverOut;
    };

    for (let run = 0; run < 400; run += 1) {
      const frozen = new Map<string, FrozenPeriodFigures>();
      const live = new Map<string, LivePeriodFigures>();

      for (let back = 1; back <= 15; back += 1) {
        const period = shiftPeriod(PERIOD, -back);

        if (random() < 0.3) {
          frozen.set(period, {
            status: statuses[Math.floor(random() * statuses.length)],
            netSales: D(Math.round((random() - 0.5) * 200_000)),
          });
        }

        if (random() < 0.7) {
          live.set(period, {
            gross: D(Math.round(random() * 100_000)),
            refunds: D(Math.round(random() * 150_000)),
          });
        }
      }

      expect(
        foldCarryOver({ periods, frozen, live, feeBps: 100 }).toString(),
      ).toBe(recursive(PERIOD, 0, frozen, live).toString());
    }
  });
});
