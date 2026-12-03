export const MAX_BACKOFF_MS = 60 * 60 * 1000;
export const MAX_AUTOMATIC_DELAY_MS = 12 * 60 * 60 * 1000;
export const DEDUPE_SAFE_WINDOW_MS = 20 * 60 * 60 * 1000;
export const AUTOMATIC_RETRY_HORIZON_MS = 18 * 60 * 60 * 1000;
export const ACCOUNT_WAIT_MS = 5 * 60 * 1000;
export const DEDUPE_REVIEW_CODE = 'REQUIRES_MANUAL_REVIEW_DEDUPE_WINDOW';

export function isOutsideDedupeWindow(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() > DEDUPE_SAFE_WINDOW_MS;
}

export function computeBackoffMs(attempts: number, baseMs: number): number {
  const exponent = Math.max(attempts - 1, 0);

  return Math.min(baseMs * 2 ** exponent, MAX_BACKOFF_MS);
}

export function isExhausted(attempts: number, maxAttempts: number): boolean {
  return attempts >= maxAttempts;
}

export function isWithinAutomaticHorizon(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() < AUTOMATIC_RETRY_HORIZON_MS;
}

export function computeAccountWaitAt(createdAt: Date, now: Date): Date | null {
  return isWithinAutomaticHorizon(createdAt, now)
    ? new Date(now.getTime() + ACCOUNT_WAIT_MS)
    : null;
}

export function computeNextAttemptAt(
  now: Date,
  attempts: number,
  baseMs: number,
  maxAttempts: number,
  retryAfterMs?: number,
  createdAt?: Date,
): Date | null {
  const exhausted = isExhausted(attempts, maxAttempts);

  if (exhausted && !(createdAt && isWithinAutomaticHorizon(createdAt, now))) {
    return null;
  }

  const backoff = exhausted
    ? MAX_BACKOFF_MS
    : computeBackoffMs(attempts, baseMs);
  const delay = Math.min(
    Math.max(backoff, retryAfterMs ?? 0),
    MAX_AUTOMATIC_DELAY_MS,
  );

  return new Date(now.getTime() + delay);
}
