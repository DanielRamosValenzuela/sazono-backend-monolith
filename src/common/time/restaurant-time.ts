const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_RESTAURANT_TIMEZONE = 'America/Santiago';
export const DEFAULT_BUSINESS_DAY_START_HOUR = 4;

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = zonedFormatters.get(timeZone);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zonedFormatters.set(timeZone, formatter);
  }

  return formatter;
}

function readZonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = zonedFormatter(timeZone).formatToParts(date);
  const read = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);

  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

function zonedOffsetMs(date: Date, timeZone: string): number {
  const parts = readZonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );

  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

const pad = (value: number): string => String(value).padStart(2, '0');

export function isValidTimeZone(timeZone: string): boolean {
  try {
    zonedFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function safeTimeZone(timeZone: string | null | undefined): string {
  return timeZone && isValidTimeZone(timeZone)
    ? timeZone
    : DEFAULT_RESTAURANT_TIMEZONE;
}

export function isDateKey(value: string): boolean {
  if (!DATE_KEY_PATTERN.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function zonedDateKey(date: Date, timeZone: string): string {
  const parts = readZonedParts(date, timeZone);

  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const shifted = new Date(
    new Date(`${dateKey}T00:00:00.000Z`).getTime() + days * DAY_MS,
  );

  return shifted.toISOString().slice(0, 10);
}

export function daysBetweenDateKeys(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00.000Z`).getTime() -
      new Date(`${from}T00:00:00.000Z`).getTime()) /
      DAY_MS,
  );
}

export function zonedStartOfDay(dateKey: string, timeZone: string): Date {
  const wallClockAsUtc = new Date(`${dateKey}T00:00:00.000Z`).getTime();
  const firstGuess =
    wallClockAsUtc - zonedOffsetMs(new Date(wallClockAsUtc), timeZone);
  let instant = wallClockAsUtc - zonedOffsetMs(new Date(firstGuess), timeZone);

  while (zonedDateKey(new Date(instant), timeZone) < dateKey) {
    instant += HOUR_MS;
  }

  return new Date(instant);
}

export function zonedWeekdayMinute(
  date: Date,
  timeZone: string,
): { isoDay: number; minute: number; dateKey: string } {
  const parts = readZonedParts(date, timeZone);
  const dateKey = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const utcDay = new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();

  return {
    isoDay: utcDay === 0 ? 7 : utcDay,
    minute: parts.hour * 60 + parts.minute,
    dateKey,
  };
}

export function zonedInstantAt(
  dateKey: string,
  hour: number,
  timeZone: string,
): Date {
  return zonedInstantAtMinute(dateKey, hour * 60, timeZone);
}

export function zonedInstantAtMinute(
  dateKey: string,
  minute: number,
  timeZone: string,
): Date {
  const wallClockAsUtc =
    new Date(`${dateKey}T00:00:00.000Z`).getTime() + minute * MINUTE_MS;
  const firstGuess =
    wallClockAsUtc - zonedOffsetMs(new Date(wallClockAsUtc), timeZone);
  let instant = wallClockAsUtc - zonedOffsetMs(new Date(firstGuess), timeZone);

  while (
    instant + zonedOffsetMs(new Date(instant), timeZone) <
    wallClockAsUtc
  ) {
    instant += HOUR_MS;
  }

  return new Date(instant);
}

export function businessDateKey(
  date: Date,
  timeZone: string,
  startHour: number,
): string {
  const key = zonedDateKey(date, timeZone);

  return readZonedParts(date, timeZone).hour < startHour
    ? addDaysToDateKey(key, -1)
    : key;
}

export function formatZonedDateTime(date: Date, timeZone: string): string {
  const parts = readZonedParts(date, timeZone);

  return `${pad(parts.day)}-${pad(parts.month)}-${parts.year} ${pad(parts.hour)}:${pad(parts.minute)}`;
}
