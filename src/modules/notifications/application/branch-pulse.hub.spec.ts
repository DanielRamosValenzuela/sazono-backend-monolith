import { BranchPulseHub } from './branch-pulse.hub';

describe('BranchPulseHub', () => {
  let hub: BranchPulseHub;
  let base: number;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-05T12:00:00.000Z'));
    hub = new BranchPulseHub();
    base = Date.now();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const listenerCount = (branchId: string) =>
    (
      hub as unknown as {
        emitter: { listenerCount: (name: string) => number };
      }
    ).emitter.listenerCount(branchId);

  it('starts every branch at the same stable base', () => {
    expect(hub.snapshot('branch-a')).toEqual({ cursor: base, changed: [] });
    expect(hub.snapshot('branch-b')).toEqual({ cursor: base, changed: [] });
    expect(hub.snapshot('branch-a')).toEqual(hub.snapshot('branch-a'));
  });

  it('increments the cursor and marks only the bumped topics', () => {
    hub.bump('branch-a', ['kitchen']);

    expect(hub.snapshot('branch-a')).toEqual({
      cursor: base + 1,
      changed: [],
    });
    expect(hub.snapshot('branch-a', base)).toEqual({
      cursor: base + 1,
      changed: ['kitchen'],
    });

    hub.bump('branch-a', ['floor', 'alerts']);

    expect(hub.snapshot('branch-a', base)).toEqual({
      cursor: base + 2,
      changed: ['kitchen', 'floor', 'alerts'],
    });
    expect(hub.snapshot('branch-a', base + 1)).toEqual({
      cursor: base + 2,
      changed: ['floor', 'alerts'],
    });
    expect(hub.snapshot('branch-a', base + 2)).toEqual({
      cursor: base + 2,
      changed: [],
    });
  });

  it('ignores a bump without valid topics', () => {
    hub.bump('branch-a', []);
    hub.bump('branch-a', ['nope' as never]);

    expect(hub.snapshot('branch-a')).toEqual({ cursor: base, changed: [] });
  });

  it('answers a wait without cursor right away with no changes', async () => {
    hub.bump('branch-a', ['kitchen']);

    await expect(hub.wait('branch-a', undefined, 25_000)).resolves.toEqual({
      cursor: base + 1,
      changed: [],
    });
    expect(listenerCount('branch-a')).toBe(0);
  });

  it('forces a full resync when the cursor predates the process base', async () => {
    await expect(hub.wait('branch-a', 1, 25_000)).resolves.toEqual({
      cursor: base,
      changed: ['kitchen', 'floor', 'alerts'],
    });
  });

  it('forces a full resync when the cursor is ahead of the server', async () => {
    hub.bump('branch-a', ['kitchen']);

    await expect(
      hub.wait('branch-a', base + 10_000_000_000, 25_000),
    ).resolves.toEqual({
      cursor: base + 1,
      changed: ['kitchen', 'floor', 'alerts'],
    });
    expect(listenerCount('branch-a')).toBe(0);
  });

  it('returns at once when changes already happened after the cursor', async () => {
    hub.bump('branch-a', ['floor']);

    await expect(hub.wait('branch-a', base, 25_000)).resolves.toEqual({
      cursor: base + 1,
      changed: ['floor'],
    });
    expect(listenerCount('branch-a')).toBe(0);
  });

  it('wakes a pending wait on bump with only the topics after the cursor', async () => {
    hub.bump('branch-a', ['alerts']);
    const cursor = hub.snapshot('branch-a').cursor;
    const pending = hub.wait('branch-a', cursor, 25_000);

    expect(listenerCount('branch-a')).toBe(1);

    hub.bump('branch-a', ['kitchen', 'floor']);

    await expect(pending).resolves.toEqual({
      cursor: cursor + 1,
      changed: ['kitchen', 'floor'],
    });
    expect(listenerCount('branch-a')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('shows two bumps of the same turn in a single response', async () => {
    const pending = hub.wait('branch-a', base, 25_000);

    hub.bump('branch-a', ['kitchen']);
    hub.bump('branch-a', ['alerts']);

    await expect(pending).resolves.toEqual({
      cursor: base + 2,
      changed: ['kitchen', 'alerts'],
    });
  });

  it('expires on timeout with no changes and the same cursor', async () => {
    const pending = hub.wait('branch-a', base, 25_000);

    jest.advanceTimersByTime(24_999);
    expect(listenerCount('branch-a')).toBe(1);

    jest.advanceTimersByTime(1);

    await expect(pending).resolves.toEqual({ cursor: base, changed: [] });
    expect(listenerCount('branch-a')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('answers a zero timeout immediately', async () => {
    await expect(hub.wait('branch-a', base, 0)).resolves.toEqual({
      cursor: base,
      changed: [],
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('releases the listener and the timer when the client aborts', async () => {
    const controller = new AbortController();
    const pending = hub.wait('branch-a', base, 25_000, controller.signal);

    expect(listenerCount('branch-a')).toBe(1);
    expect(jest.getTimerCount()).toBe(1);

    controller.abort();

    await expect(pending).resolves.toEqual({ cursor: base, changed: [] });
    expect(listenerCount('branch-a')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not wait when the signal is already aborted', async () => {
    const controller = new AbortController();

    controller.abort();

    await expect(
      hub.wait('branch-a', base, 25_000, controller.signal),
    ).resolves.toEqual({ cursor: base, changed: [] });
    expect(listenerCount('branch-a')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('isolates branches from each other', async () => {
    const pending = hub.wait('branch-a', base, 25_000);

    hub.bump('branch-b', ['kitchen']);

    expect(listenerCount('branch-a')).toBe(1);
    expect(hub.snapshot('branch-a', base)).toEqual({
      cursor: base,
      changed: [],
    });
    expect(hub.snapshot('branch-b', base)).toEqual({
      cursor: base + 1,
      changed: ['kitchen'],
    });

    jest.advanceTimersByTime(25_000);

    await expect(pending).resolves.toEqual({ cursor: base, changed: [] });
  });

  it('wakes every pending wait when the module is destroyed', async () => {
    const first = hub.wait('branch-a', base, 25_000);
    const second = hub.wait('branch-b', base, 25_000);

    hub.onModuleDestroy();

    await expect(first).resolves.toEqual({ cursor: base, changed: [] });
    await expect(second).resolves.toEqual({ cursor: base, changed: [] });
    expect(listenerCount('branch-a')).toBe(0);
    expect(listenerCount('branch-b')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });
});
