import type { CacheStore } from './cache-store';

const inFlight = new Map<string, Promise<unknown>>();

export async function cached<T>(
  cache: CacheStore,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const hit = await cache.get<{ value: T }>(key);

  if (hit) {
    return hit.value;
  }

  const pending = inFlight.get(key) as Promise<T> | undefined;

  if (pending) {
    return pending;
  }

  const load: Promise<T> = loader()
    .then(async (value) => {
      if (inFlight.get(key) === load) {
        await cache.set(key, { value }, ttlMs);
      }

      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === load) {
        inFlight.delete(key);
      }
    });

  inFlight.set(key, load);

  return load;
}

export async function invalidateCached(
  cache: CacheStore,
  key: string,
): Promise<void> {
  inFlight.delete(key);
  await cache.delete(key);
}
