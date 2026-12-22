import {
  DEFAULT_RESTAURANT_TIMEZONE,
  zonedDateKey,
} from '../../../common/time/restaurant-time';
import { shiftPeriod } from './fee-calculation';

export type FeeRate = { effectiveMonth: Date; feeBps: number };

export function periodMonthDate(period: string): Date {
  return new Date(`${period}-01T00:00:00.000Z`);
}

export function currentFeePeriod(
  timeZone = DEFAULT_RESTAURANT_TIMEZONE,
  now = new Date(),
): string {
  const [platform, local] = [DEFAULT_RESTAURANT_TIMEZONE, timeZone].map(
    (zone) => zonedDateKey(now, zone).slice(0, 7),
  );

  return local > platform ? local : platform;
}

export function nextFeePeriod(timeZone?: string, now = new Date()): string {
  return shiftPeriod(currentFeePeriod(timeZone, now), 1);
}

export function feeBpsForPeriod(
  period: string,
  baseBps: number,
  rates: FeeRate[] = [],
): number {
  const month = periodMonthDate(period).getTime();
  let effective: FeeRate | null = null;

  for (const rate of rates) {
    const from = rate.effectiveMonth.getTime();

    if (
      from <= month &&
      (!effective || from > effective.effectiveMonth.getTime())
    ) {
      effective = rate;
    }
  }

  return effective ? effective.feeBps : baseBps;
}
