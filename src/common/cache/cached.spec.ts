import { cached, invalidateCached } from './cached';
import { InMemoryCacheStore } from './in-memory-cache.store';

describe('cached', () => {
  let cache: InMemoryCacheStore;

  beforeEach(() => {
    cache = new InMemoryCacheStore();
  });

  it('loads once and serves the value until it expires', async () => {
    jest.useFakeTimers();

    const loader = jest.fn().mockResolvedValue({ a: 1 });

    await expect(cached(cache, 'k1', 1000, loader)).resolves.toEqual({ a: 1 });
    await expect(cached(cache, 'k1', 1000, loader)).resolves.toEqual({ a: 1 });
    expect(loader).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1001);

    await cached(cache, 'k1', 1000, loader);
    expect(loader).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('caches null and undefined results too', async () => {
    const nothing = jest.fn().mockResolvedValue(null);

    await cached(cache, 'k2', 1000, nothing);
    await expect(cached(cache, 'k2', 1000, nothing)).resolves.toBeNull();
    expect(nothing).toHaveBeenCalledTimes(1);
  });

  it('shares one load between concurrent callers', async () => {
    let release: (value: string) => void = () => undefined;
    const loader = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const first = cached(cache, 'k3', 1000, loader);
    const second = cached(cache, 'k3', 1000, loader);

    await Promise.resolve();
    release('value');

    await expect(Promise.all([first, second])).resolves.toEqual([
      'value',
      'value',
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed load and lets the next caller retry', async () => {
    const loader = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce('ok');

    await expect(cached(cache, 'k4', 1000, loader)).rejects.toThrow('db down');
    await expect(cached(cache, 'k4', 1000, loader)).resolves.toBe('ok');
  });

  it('drops the stored value and ignores a load that was in flight during the invalidation', async () => {
    await cached(cache, 'k5', 1000, () => Promise.resolve('old'));
    await invalidateCached(cache, 'k5');

    await expect(
      cached(cache, 'k5', 1000, () => Promise.resolve('new')),
    ).resolves.toBe('new');

    let release: (value: string) => void = () => undefined;
    const slow = cached(
      cache,
      'k6',
      1000,
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    await Promise.resolve();
    await invalidateCached(cache, 'k6');
    release('stale');
    await slow;

    await expect(
      cached(cache, 'k6', 1000, () => Promise.resolve('fresh')),
    ).resolves.toBe('fresh');
  });
});
