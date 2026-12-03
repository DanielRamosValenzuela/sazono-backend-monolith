export const ATTENTION_KINDS = [
  'TAX_DOCUMENTS_FAILED',
  'PRINTERS_OFFLINE',
  'TERMINAL_CHARGES_UNKNOWN',
  'PAYMENT_ACCOUNT_ERROR',
  'STALE_TABLES',
  'UNAVAILABLE_MENU_ITEMS',
] as const;

export type AttentionKind = (typeof ATTENTION_KINDS)[number];

export type AttentionCount = { count: number; samples: string[] };

export const ATTENTION_SAMPLE_LIMIT = 3;
export const ATTENTION_CACHE_TTL_MS = 15_000;
export const STALE_TABLE_SESSION_MINUTES = 30;
