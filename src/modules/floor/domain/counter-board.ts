import { Prisma } from '@prisma/client';
import {
  COUNTER_FOOD_PENDING_READINESS,
  classifyCounterSection,
  type CounterReadiness,
  type CounterSection,
} from './counter-readiness';

export const COUNTER_BOARD_DEFAULT_LIMIT = 50;
export const COUNTER_BOARD_DEFAULT_DONE_LIMIT = 10;
export const COUNTER_BOARD_MAX_LIMIT = 200;
export const COUNTER_BOARD_MAX_SEARCH_LENGTH = 40;

export interface CounterBoardSourceItem {
  tableSessionId: string;
  ticketNumber: number | null;
  customerLabel: string | null;
  openedAt: string;
  readiness: CounterReadiness;
  bill: { remaining: string };
}

export interface CounterBoardOptions {
  q?: string;
  section?: CounterSection;
  limit?: number;
  doneLimit?: number;
}

export interface CounterBoard<T> {
  totalOpen: number;
  foodPending: number;
  counts: { total: number; ready: number; active: number; done: number };
  sections: { ready: T[]; active: T[]; done: T[] };
}

export function normalizeCounterSearch(raw?: string): string {
  return (raw ?? '').trim().replace(/^#/, '').toLowerCase();
}

function compareByOpenedAt(
  a: CounterBoardSourceItem,
  b: CounterBoardSourceItem,
): number {
  if (a.openedAt !== b.openedAt) {
    return a.openedAt < b.openedAt ? -1 : 1;
  }

  if (a.tableSessionId === b.tableSessionId) {
    return 0;
  }

  return a.tableSessionId < b.tableSessionId ? -1 : 1;
}

export function buildCounterBoard<T extends CounterBoardSourceItem>(
  items: T[],
  options: CounterBoardOptions = {},
): CounterBoard<T> {
  const q = normalizeCounterSearch(options.q);
  const limit = options.limit ?? COUNTER_BOARD_DEFAULT_LIMIT;
  const doneLimit = options.doneLimit ?? COUNTER_BOARD_DEFAULT_DONE_LIMIT;

  const foodPending = items.filter((item) =>
    COUNTER_FOOD_PENDING_READINESS.includes(item.readiness),
  ).length;

  const matching = q
    ? items.filter(
        (item) =>
          String(item.ticketNumber ?? '').includes(q) ||
          (item.customerLabel ?? '').toLowerCase().includes(q),
      )
    : items;

  const grouped: Record<CounterSection, T[]> = {
    ready: [],
    active: [],
    done: [],
  };

  for (const item of matching) {
    grouped[
      classifyCounterSection(
        item.readiness,
        new Prisma.Decimal(item.bill.remaining),
      )
    ].push(item);
  }

  grouped.ready.sort(compareByOpenedAt);
  grouped.active.sort(compareByOpenedAt);
  grouped.done.sort((a, b) => compareByOpenedAt(b, a));

  const pick = (section: CounterSection, max: number): T[] =>
    !options.section || options.section === section
      ? grouped[section].slice(0, max)
      : [];

  return {
    totalOpen: items.length,
    foodPending,
    counts: {
      total: matching.length,
      ready: grouped.ready.length,
      active: grouped.active.length,
      done: grouped.done.length,
    },
    sections: {
      ready: pick('ready', limit),
      active: pick('active', limit),
      done: pick('done', doneLimit),
    },
  };
}
