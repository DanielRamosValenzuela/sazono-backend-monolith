import {
  addDaysToDateKey,
  businessDateKey,
  daysBetweenDateKeys,
  formatZonedDateTime,
  isDateKey,
  safeTimeZone,
  zonedDateKey,
  zonedInstantAt,
  zonedInstantAtMinute,
  zonedStartOfDay,
  zonedWeekdayMinute,
} from './restaurant-time';

const SANTIAGO = 'America/Santiago';

describe('restaurant-time', () => {
  it('starts a summer day at 03:00Z (UTC-3) and a winter day at 04:00Z (UTC-4)', () => {
    expect(zonedStartOfDay('2026-01-15', SANTIAGO).toISOString()).toBe(
      '2026-01-15T03:00:00.000Z',
    );
    expect(zonedStartOfDay('2026-07-15', SANTIAGO).toISOString()).toBe(
      '2026-07-15T04:00:00.000Z',
    );
  });

  it('handles the daylight saving transition days', () => {
    const before = zonedStartOfDay('2026-09-05', SANTIAGO);
    const after = zonedStartOfDay('2026-09-07', SANTIAGO);

    expect(before.toISOString()).toBe('2026-09-05T04:00:00.000Z');
    expect(after.toISOString()).toBe('2026-09-07T03:00:00.000Z');
    expect(
      zonedDateKey(zonedStartOfDay('2026-09-06', SANTIAGO), SANTIAGO),
    ).toBe('2026-09-06');
  });

  it('keeps 23:30 Santiago on the same local day even though UTC is already the next day', () => {
    const lateSale = new Date('2026-07-16T03:30:00.000Z');

    expect(zonedDateKey(lateSale, SANTIAGO)).toBe('2026-07-15');
    expect(lateSale.getTime()).toBeLessThan(
      zonedStartOfDay('2026-07-16', SANTIAGO).getTime(),
    );
    expect(lateSale.getTime()).toBeGreaterThanOrEqual(
      zonedStartOfDay('2026-07-15', SANTIAGO).getTime(),
    );
  });

  it('formats dates as dd-MM-yyyy HH:mm in the restaurant timezone', () => {
    expect(
      formatZonedDateTime(new Date('2026-07-16T03:30:00.000Z'), SANTIAGO),
    ).toBe('15-07-2026 23:30');
  });

  it('validates and shifts date keys', () => {
    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('2026-02-28')).toBe(true);
    expect(isDateKey('2026-2-8')).toBe(false);
    expect(addDaysToDateKey('2026-02-28', 1)).toBe('2026-03-01');
    expect(daysBetweenDateKeys('2026-01-01', '2026-01-03')).toBe(2);
  });
  describe('business day', () => {
    it('equals the calendar day start when the hour is 0, DST days included', () => {
      for (const key of [
        '2026-01-15',
        '2026-04-04',
        '2026-04-05',
        '2026-07-15',
        '2026-09-05',
        '2026-09-06',
        '2026-09-07',
      ]) {
        expect(zonedInstantAt(key, 0, SANTIAGO).toISOString()).toBe(
          zonedStartOfDay(key, SANTIAGO).toISOString(),
        );
      }
    });

    it('starts the day at the given local hour in summer and winter', () => {
      expect(zonedInstantAt('2026-01-15', 4, SANTIAGO).toISOString()).toBe(
        '2026-01-15T07:00:00.000Z',
      );
      expect(zonedInstantAt('2026-07-15', 4, SANTIAGO).toISOString()).toBe(
        '2026-07-15T08:00:00.000Z',
      );
    });

    it('resolves the hour with the offset of that day across the daylight saving changes', () => {
      expect(zonedInstantAt('2026-09-05', 4, SANTIAGO).toISOString()).toBe(
        '2026-09-05T08:00:00.000Z',
      );
      expect(zonedInstantAt('2026-09-06', 4, SANTIAGO).toISOString()).toBe(
        '2026-09-06T07:00:00.000Z',
      );
      expect(zonedInstantAt('2026-04-04', 4, SANTIAGO).toISOString()).toBe(
        '2026-04-04T07:00:00.000Z',
      );
      expect(zonedInstantAt('2026-04-05', 4, SANTIAGO).toISOString()).toBe(
        '2026-04-05T08:00:00.000Z',
      );
      expect(zonedInstantAt('2026-09-06', 0, SANTIAGO).toISOString()).toBe(
        '2026-09-06T04:00:00.000Z',
      );
    });

    it('keeps the window of the day before a daylight saving change at 23 or 25 hours', () => {
      const hours = (from: string, to: string) =>
        (zonedInstantAt(to, 4, SANTIAGO).getTime() -
          zonedInstantAt(from, 4, SANTIAGO).getTime()) /
        3_600_000;

      expect(hours('2026-09-05', '2026-09-06')).toBe(23);
      expect(hours('2026-04-04', '2026-04-05')).toBe(25);
      expect(hours('2026-12-01', '2026-12-02')).toBe(24);
    });

    it('assigns 01:30 to the previous business day and 04:00 to the new one', () => {
      expect(
        businessDateKey(new Date('2026-12-02T04:30:00.000Z'), SANTIAGO, 4),
      ).toBe('2026-12-01');
      expect(
        businessDateKey(new Date('2026-12-02T06:59:59.000Z'), SANTIAGO, 4),
      ).toBe('2026-12-01');
      expect(
        businessDateKey(new Date('2026-12-02T07:00:00.000Z'), SANTIAGO, 4),
      ).toBe('2026-12-02');
      expect(
        businessDateKey(new Date('2026-12-02T04:30:00.000Z'), SANTIAGO, 0),
      ).toBe('2026-12-02');
    });

    it('rolls the previous business day across a month boundary', () => {
      expect(
        businessDateKey(new Date('2026-12-01T05:00:00.000Z'), SANTIAGO, 4),
      ).toBe('2026-11-30');
    });
  });

  describe('safeTimeZone', () => {
    it('keeps a valid zone and falls back to Santiago for null, empty or invalid zones', () => {
      expect(safeTimeZone('America/Bogota')).toBe('America/Bogota');
      expect(safeTimeZone(SANTIAGO)).toBe(SANTIAGO);
      expect(safeTimeZone(null)).toBe(SANTIAGO);
      expect(safeTimeZone(undefined)).toBe(SANTIAGO);
      expect(safeTimeZone('')).toBe(SANTIAGO);
      expect(safeTimeZone('Mars/Olympus')).toBe(SANTIAGO);
    });
  });

  describe('zonedWeekdayMinute', () => {
    it('reads the ISO weekday, the minute of the day and the date key in one call', () => {
      expect(
        zonedWeekdayMinute(new Date('2026-12-07T03:00:00.000Z'), SANTIAGO),
      ).toEqual({ isoDay: 1, minute: 0, dateKey: '2026-12-07' });
      expect(
        zonedWeekdayMinute(new Date('2026-12-14T02:59:00.000Z'), SANTIAGO),
      ).toEqual({ isoDay: 7, minute: 23 * 60 + 59, dateKey: '2026-12-13' });
    });

    it('follows the zone, not UTC, when the day changes', () => {
      const instant = new Date('2026-12-05T01:30:00.000Z');

      expect(zonedWeekdayMinute(instant, SANTIAGO)).toEqual({
        isoDay: 5,
        minute: 22 * 60 + 30,
        dateKey: '2026-12-04',
      });
      expect(zonedWeekdayMinute(instant, 'Asia/Tokyo')).toEqual({
        isoDay: 6,
        minute: 10 * 60 + 30,
        dateKey: '2026-12-05',
      });
    });

    it('keeps the local wall clock around the spring daylight saving jump of Chile', () => {
      expect(
        zonedWeekdayMinute(new Date('2026-09-06T03:59:00.000Z'), SANTIAGO),
      ).toEqual({ isoDay: 6, minute: 23 * 60 + 59, dateKey: '2026-09-05' });
      expect(
        zonedWeekdayMinute(new Date('2026-09-06T04:00:00.000Z'), SANTIAGO),
      ).toEqual({ isoDay: 7, minute: 60, dateKey: '2026-09-06' });
    });
  });

  describe('zonedInstantAtMinute', () => {
    it('resolves minutes of the day in summer and winter', () => {
      expect(
        zonedInstantAtMinute('2026-01-15', 90, SANTIAGO).toISOString(),
      ).toBe('2026-01-15T04:30:00.000Z');
      expect(
        zonedInstantAtMinute('2026-07-15', 90, SANTIAGO).toISOString(),
      ).toBe('2026-07-15T05:30:00.000Z');
    });

    it('accepts minutes past 1440 for windows that cross midnight', () => {
      expect(
        zonedInstantAtMinute('2026-12-01', 1500, SANTIAGO).toISOString(),
      ).toBe(zonedInstantAtMinute('2026-12-02', 60, SANTIAGO).toISOString());
      expect(
        zonedInstantAtMinute('2026-12-01', 1500, SANTIAGO).toISOString(),
      ).toBe('2026-12-02T04:00:00.000Z');
    });

    it('matches zonedInstantAt for whole hours on regular and daylight saving days', () => {
      for (const key of [
        '2026-01-15',
        '2026-07-15',
        '2026-09-05',
        '2026-09-06',
        '2026-04-05',
      ]) {
        for (const hour of [0, 4, 12, 23]) {
          expect(
            zonedInstantAtMinute(key, hour * 60, SANTIAGO).toISOString(),
          ).toBe(zonedInstantAt(key, hour, SANTIAGO).toISOString());
        }
      }
    });

    it('moves a minute that does not exist in the spring jump to the first valid hour', () => {
      expect(
        zonedInstantAtMinute('2026-09-06', 30, SANTIAGO).toISOString(),
      ).toBe('2026-09-06T04:30:00.000Z');
      expect(
        zonedWeekdayMinute(
          zonedInstantAtMinute('2026-09-06', 30, SANTIAGO),
          SANTIAGO,
        ).minute,
      ).toBe(90);
    });
  });
});
