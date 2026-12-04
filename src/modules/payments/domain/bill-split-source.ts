export const BILL_SPLIT_SOURCE_STAFF = 'STAFF';
export const BILL_SPLIT_SOURCE_DINER = 'DINER';

export const DINER_SPLIT_MODES = ['EQUAL', 'ITEMS'] as const;

export type DinerSplitMode = (typeof DINER_SPLIT_MODES)[number];
