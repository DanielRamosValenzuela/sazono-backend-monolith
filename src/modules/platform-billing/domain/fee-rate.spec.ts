import { feeBpsForPeriod, nextFeePeriod, periodMonthDate } from './fee-rate';

describe('fee rates by period', () => {
  const rates = [
    { effectiveMonth: periodMonthDate('2027-03'), feeBps: 200 },
    { effectiveMonth: periodMonthDate('2027-01'), feeBps: 150 },
  ];

  it.each([
    ['2026-12', 100],
    ['2027-01', 150],
    ['2027-02', 150],
    ['2027-03', 200],
    ['2028-01', 200],
  ])('charges the rate in force in %s', (period, expected) => {
    expect(feeBpsForPeriod(period, 100, rates)).toBe(expected);
  });

  it('uses the base rate when there are no changes', () => {
    expect(feeBpsForPeriod('2027-01', 100)).toBe(100);
  });

  it('starts changes on the month after the current one in Chile', () => {
    const santiago = 'America/Santiago';

    expect(nextFeePeriod(santiago, new Date('2027-01-01T01:00:00.000Z'))).toBe(
      '2027-01',
    );
    expect(nextFeePeriod(santiago, new Date('2027-01-01T12:00:00.000Z'))).toBe(
      '2027-02',
    );
  });

  it('never reaches back into a month that already started for the restaurant', () => {
    expect(
      nextFeePeriod('Europe/Madrid', new Date('2027-04-30T23:30:00.000Z')),
    ).toBe('2027-06');
  });
});
