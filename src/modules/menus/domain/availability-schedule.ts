import {
  addDaysToDateKey,
  zonedInstantAtMinute,
  zonedWeekdayMinute,
} from '../../../common/time/restaurant-time';

export type OpeningWindow = { day: number; open: string; close: string };

export type CategoryAvailability = {
  days: number[] | null;
  from: string | null;
  until: string | null;
};

export type TimeWindow = { day: number; start: number; end: number };

type LocalMoment = { isoDay: number; minute: number };

export type OpeningHoursResult =
  | { ok: true; value: OpeningWindow[] }
  | {
      ok: false;
      reason: 'EMPTY' | 'TOO_MANY_PER_DAY' | 'SAME_TIME' | 'OVERLAP' | 'FORMAT';
    };

export type CategoryAvailabilityResult =
  | { ok: true; value: CategoryAvailability }
  | {
      ok: false;
      reason: 'ONLY_ONE_TIME' | 'SAME_TIME' | 'NO_RESTRICTION' | 'FORMAT';
    };

export type QrOrderingState = {
  open: boolean;
  closedReason: 'MANUAL' | 'OUTSIDE_HOURS' | null;
  nextOpenAt: Date | null;
  hasHours: boolean;
};

export type ScheduleCategory = {
  id: string;
  parentId: string | null;
  name: string;
  availability: unknown;
  hasItems: boolean;
};

export type HiddenCategory = {
  id: string;
  name: string;
  nextAvailableAt: Date | null;
};

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MINUTES = 1440;
const WEEK_MINUTES = 7 * DAY_MINUTES;
const MAX_WINDOWS_PER_DAY = 4;
const MAX_HIDDEN_CATEGORIES = 10;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isIsoDay = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 7;

export function parseTimeOfDay(text: unknown): number | null {
  if (typeof text !== 'string' || !TIME_PATTERN.test(text)) {
    return null;
  }

  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
}

export function normalizeOpeningHours(raw: unknown): OpeningHoursResult {
  if (!Array.isArray(raw)) {
    return { ok: false, reason: 'FORMAT' };
  }

  const windows: Array<OpeningWindow & { openAt: number; closeAt: number }> =
    [];

  for (const entry of raw) {
    if (!isRecord(entry) || !isIsoDay(entry.day)) {
      return { ok: false, reason: 'FORMAT' };
    }

    const openAt = parseTimeOfDay(entry.open);
    const closeAt = parseTimeOfDay(entry.close);

    if (openAt === null || closeAt === null) {
      return { ok: false, reason: 'FORMAT' };
    }

    windows.push({
      day: entry.day,
      open: entry.open as string,
      close: entry.close as string,
      openAt,
      closeAt,
    });
  }

  if (windows.length === 0) {
    return { ok: false, reason: 'EMPTY' };
  }

  if (windows.some((window) => window.openAt === window.closeAt)) {
    return { ok: false, reason: 'SAME_TIME' };
  }

  const perDay = new Map<number, number>();

  for (const window of windows) {
    const count = (perDay.get(window.day) ?? 0) + 1;

    if (count > MAX_WINDOWS_PER_DAY) {
      return { ok: false, reason: 'TOO_MANY_PER_DAY' };
    }

    perDay.set(window.day, count);
  }

  const ranges = windows
    .map((window) => {
      const start = (window.day - 1) * DAY_MINUTES + window.openAt;
      const length =
        window.closeAt > window.openAt
          ? window.closeAt - window.openAt
          : window.closeAt + DAY_MINUTES - window.openAt;

      return { start, end: start + length };
    })
    .sort((left, right) => left.start - right.start);

  for (let index = 0; index < ranges.length - 1; index += 1) {
    if (ranges[index].end > ranges[index + 1].start) {
      return { ok: false, reason: 'OVERLAP' };
    }
  }

  if (ranges[ranges.length - 1].end - WEEK_MINUTES > ranges[0].start) {
    return { ok: false, reason: 'OVERLAP' };
  }

  return {
    ok: true,
    value: windows
      .map(({ day, open, close }) => ({ day, open, close }))
      .sort(
        (left, right) =>
          left.day - right.day || left.open.localeCompare(right.open),
      ),
  };
}

export function normalizeCategoryAvailability(
  raw: unknown,
): CategoryAvailabilityResult {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'FORMAT' };
  }

  const { days: rawDays, from: rawFrom, until: rawUntil } = raw;
  let days: number[] | null = null;

  if (rawDays !== undefined && rawDays !== null) {
    if (
      !Array.isArray(rawDays) ||
      rawDays.length === 0 ||
      !rawDays.every(isIsoDay)
    ) {
      return { ok: false, reason: 'FORMAT' };
    }

    days = [...new Set(rawDays)].sort((left, right) => left - right);
  }

  const from = rawFrom ?? null;
  const until = rawUntil ?? null;

  if (
    (from !== null && parseTimeOfDay(from) === null) ||
    (until !== null && parseTimeOfDay(until) === null)
  ) {
    return { ok: false, reason: 'FORMAT' };
  }

  if ((from === null) !== (until === null)) {
    return { ok: false, reason: 'ONLY_ONE_TIME' };
  }

  if (from !== null && from === until) {
    return { ok: false, reason: 'SAME_TIME' };
  }

  if (from === null && (days === null || days.length === ALL_DAYS.length)) {
    return { ok: false, reason: 'NO_RESTRICTION' };
  }

  return {
    ok: true,
    value: { days, from: from as string | null, until: until as string | null },
  };
}

export function parseStoredOpeningHours(raw: unknown): OpeningWindow[] | null {
  const result = normalizeOpeningHours(raw);

  return result.ok ? result.value : null;
}

export function parseStoredAvailability(
  raw: unknown,
): CategoryAvailability | null {
  const result = normalizeCategoryAvailability(raw);

  return result.ok ? result.value : null;
}

export function windowsFromOpeningHours(list: OpeningWindow[]): TimeWindow[] {
  return list.map((window) => {
    const start = parseTimeOfDay(window.open) ?? 0;
    const close = parseTimeOfDay(window.close) ?? 0;

    return {
      day: window.day,
      start,
      end: close > start ? close : close + DAY_MINUTES,
    };
  });
}

export function windowsFromAvailability(
  availability: CategoryAvailability,
): TimeWindow[] {
  const days = availability.days ?? ALL_DAYS;
  const from = parseTimeOfDay(availability.from);
  const until = parseTimeOfDay(availability.until);

  if (from === null || until === null) {
    return days.map((day) => ({ day, start: 0, end: DAY_MINUTES }));
  }

  const end = until > from ? until : until + DAY_MINUTES;

  return days.map((day) => ({ day, start: from, end }));
}

export function isWithinWindows(
  windows: TimeWindow[],
  local: LocalMoment,
): boolean {
  const previousDay = local.isoDay === 1 ? 7 : local.isoDay - 1;

  return windows.some(
    (window) =>
      (window.day === local.isoDay &&
        window.start <= local.minute &&
        local.minute < window.end) ||
      (window.day === previousDay &&
        window.end > DAY_MINUTES &&
        local.minute < window.end - DAY_MINUTES),
  );
}

function nextStartFrom(
  windows: TimeWindow[],
  local: { isoDay: number; minute: number; dateKey: string },
  timeZone: string,
): Date | null {
  for (let offset = 0; offset <= 7; offset += 1) {
    const day = ((local.isoDay - 1 + offset) % 7) + 1;
    const starts = windows
      .filter(
        (window) =>
          window.day === day && (offset > 0 || window.start > local.minute),
      )
      .map((window) => window.start);

    if (starts.length > 0) {
      return zonedInstantAtMinute(
        addDaysToDateKey(local.dateKey, offset),
        Math.min(...starts),
        timeZone,
      );
    }
  }

  return null;
}

export function nextStartAfter(
  windows: TimeWindow[],
  now: Date,
  timeZone: string,
): Date | null {
  if (windows.length === 0) {
    return null;
  }

  return nextStartFrom(windows, zonedWeekdayMinute(now, timeZone), timeZone);
}

export function evaluateQrOrdering(input: {
  manualEnabled: boolean;
  openingHours: unknown;
  now: Date;
  timeZone: string;
}): QrOrderingState {
  const hours = parseStoredOpeningHours(input.openingHours);
  const hasHours = hours !== null;

  if (!input.manualEnabled) {
    return { open: false, closedReason: 'MANUAL', nextOpenAt: null, hasHours };
  }

  if (!hours) {
    return { open: true, closedReason: null, nextOpenAt: null, hasHours };
  }

  const windows = windowsFromOpeningHours(hours);
  const local = zonedWeekdayMinute(input.now, input.timeZone);

  if (isWithinWindows(windows, local)) {
    return { open: true, closedReason: null, nextOpenAt: null, hasHours };
  }

  return {
    open: false,
    closedReason: 'OUTSIDE_HOURS',
    nextOpenAt: nextStartFrom(windows, local, input.timeZone),
    hasHours,
  };
}

function isActiveNow(
  availability: CategoryAvailability | null,
  local: LocalMoment,
): boolean {
  return (
    availability === null ||
    isWithinWindows(windowsFromAvailability(availability), local)
  );
}

export function partitionCategoriesBySchedule(
  categories: ScheduleCategory[],
  now: Date,
  timeZone: string,
): {
  visibleIds: Set<string>;
  hidden: HiddenCategory[];
  hasSchedule: boolean;
} {
  const local = zonedWeekdayMinute(now, timeZone);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const parsed = new Map(
    categories.map((category) => [
      category.id,
      parseStoredAvailability(category.availability),
    ]),
  );
  const ownActive = new Map(
    categories.map((category) => [
      category.id,
      isActiveNow(parsed.get(category.id) ?? null, local),
    ]),
  );
  const visibility = new Map<string, boolean>();

  const isVisible = (id: string): boolean => {
    const known = visibility.get(id);

    if (known !== undefined) {
      return known;
    }

    visibility.set(id, false);

    const category = byId.get(id);
    const parentId = category?.parentId ?? null;
    const result =
      (ownActive.get(id) ?? true) &&
      (parentId === null || !byId.has(parentId) || isVisible(parentId));

    visibility.set(id, result);

    return result;
  };

  const visibleIds = new Set(
    categories
      .filter((category) => isVisible(category.id))
      .map((category) => category.id),
  );
  const subtreeHasItems = new Map<string, boolean>();

  for (const category of categories) {
    if (!category.hasItems) {
      continue;
    }

    const seen = new Set<string>();
    let currentId: string | null = category.id;

    while (currentId && !seen.has(currentId) && byId.has(currentId)) {
      seen.add(currentId);
      subtreeHasItems.set(currentId, true);
      currentId = byId.get(currentId)?.parentId ?? null;
    }
  }

  const hidden = categories
    .filter((category) => {
      if (ownActive.get(category.id) || !subtreeHasItems.get(category.id)) {
        return false;
      }

      const parentId = category.parentId;

      return parentId === null || !byId.has(parentId) || isVisible(parentId);
    })
    .map((category) => {
      const availability = parsed.get(category.id) ?? null;

      return {
        id: category.id,
        name: category.name,
        nextAvailableAt: availability
          ? nextStartFrom(
              windowsFromAvailability(availability),
              local,
              timeZone,
            )
          : null,
      };
    })
    .sort((left, right) => {
      if (left.nextAvailableAt === null || right.nextAvailableAt === null) {
        return (
          Number(left.nextAvailableAt === null) -
          Number(right.nextAvailableAt === null)
        );
      }

      return left.nextAvailableAt.getTime() - right.nextAvailableAt.getTime();
    })
    .slice(0, MAX_HIDDEN_CATEGORIES);

  return {
    visibleIds,
    hidden,
    hasSchedule: [...parsed.values()].some((availability) => availability),
  };
}

export function firstOutOfScheduleAncestor(
  chain: Array<{ id: string; name: string; availability: unknown }>,
  now: Date,
  timeZone: string,
): { categoryName: string; nextAvailableAt: Date | null } | null {
  const local = zonedWeekdayMinute(now, timeZone);

  for (const category of chain) {
    const availability = parseStoredAvailability(category.availability);

    if (availability && !isActiveNow(availability, local)) {
      return {
        categoryName: category.name,
        nextAvailableAt: nextStartFrom(
          windowsFromAvailability(availability),
          local,
          timeZone,
        ),
      };
    }
  }

  return null;
}
