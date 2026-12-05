import {
  METHOD_LIST_PATTERN,
  TIME_PATTERN,
  WEEKDAY_LIST_PATTERN,
} from './report-filter-patterns';

export const SAVED_VIEW_TABS = [
  'sales',
  'payments',
  'refunds',
  'salesBy',
  'tips',
  'openTabs',
  'hierarchy',
  'discounts',
  'waste',
] as const;
export const SAVED_VIEW_SORT_FIELDS = [
  'date',
  'total',
  'tip',
  'order',
] as const;
export const MAX_SAVED_VIEWS = 20;
export const MAX_SAVED_VIEW_NAME = 40;
export const MAX_SAVED_VIEW_LIST = 50;

export type SavedViewTab = (typeof SAVED_VIEW_TABS)[number];
export type SavedViewSortField = (typeof SAVED_VIEW_SORT_FIELDS)[number];

type FilterRule = { pattern?: RegExp; maxLength: number };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AMOUNT_PATTERN = /^\d{1,10}$/;
const BOOLEAN_PATTERN = /^(true|false)$/;
const uuidRule: FilterRule = { pattern: UUID_PATTERN, maxLength: 36 };
const amountRule: FilterRule = { pattern: AMOUNT_PATTERN, maxLength: 10 };
const timeRule: FilterRule = { pattern: TIME_PATTERN, maxLength: 5 };

export const SAVED_VIEW_FILTER_RULES: Record<string, FilterRule> = {
  cashierId: uuidRule,
  waiterId: uuidRule,
  tableId: uuidRule,
  zoneId: uuidRule,
  method: { pattern: METHOD_LIST_PATTERN, maxLength: 200 },
  source: { pattern: METHOD_LIST_PATTERN, maxLength: 60 },
  status: { pattern: METHOD_LIST_PATTERN, maxLength: 200 },
  weekdays: { pattern: WEEKDAY_LIST_PATTERN, maxLength: 13 },
  timeFrom: timeRule,
  timeTo: timeRule,
  minTotal: amountRule,
  maxTotal: amountRule,
  minTip: amountRule,
  hasTip: { pattern: BOOLEAN_PATTERN, maxLength: 5 },
  q: { maxLength: 100 },
  productName: { maxLength: 200 },
  categoryPath: { maxLength: 900 },
};

const RULE_KEYS = new Set(Object.keys(SAVED_VIEW_FILTER_RULES));

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

export function normalizeSavedViewFilters(
  raw: unknown,
): Record<string, string> | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  const result: Record<string, string> = {};

  for (const key of Object.keys(raw)) {
    if (!RULE_KEYS.has(key)) {
      return null;
    }

    const value = raw[key];

    if (typeof value !== 'string') {
      return null;
    }

    if (value.trim() === '') {
      continue;
    }

    const rule = SAVED_VIEW_FILTER_RULES[key];

    if (
      value.length > rule.maxLength ||
      (rule.pattern !== undefined && !rule.pattern.test(value))
    ) {
      return null;
    }

    result[key] = value;
  }

  return result;
}

export function nameKeyOf(name: string): string {
  return name.trim().toLowerCase();
}
