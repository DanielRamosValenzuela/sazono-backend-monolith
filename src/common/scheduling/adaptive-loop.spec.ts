import { AdaptiveLoop } from './adaptive-loop';

const BUSY = 2000;
const IDLE = 10000;
const HOLD = 60000;

function build(
  results: (() => Promise<boolean> | boolean)[] | null = null,
  idle = IDLE,
) {
  const run = jest.fn(() => Promise.resolve(false));
  const onError = jest.fn();
  const queue = results ? [...results] : [];

  if (results) {
    run.mockImplementation(async () => {
      const next = queue.shift();

      return next ? await next() : false;
    });
  }

  const loop = new AdaptiveLoop({
    run,
    busyMs: BUSY,
    idleMs: idle,
    holdMs: HOLD,
    onError,
  });

  return { loop, run, onError };
}

async function settle(loop: AdaptiveLoop, run: jest.Mock) {
  loop.start();
  await jest.advanceTimersByTimeAsync(HOLD);
  run.mockClear();
}

describe('AdaptiveLoop', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs the first time after the busy interval and stays busy for the hold window after start', async () => {
    const { loop, run } = build();

    loop.start();
    await jest.advanceTimersByTimeAsync(BUSY - 1);
    expect(run).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HOLD - BUSY);
    expect(run).toHaveBeenCalledTimes(HOLD / BUSY);
    loop.stop();
  });

  it('runs every idle interval once the hold window passed without work', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    await jest.advanceTimersByTimeAsync(IDLE * 3);

    expect(run).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it('goes busy for the hold window after a run that found work and then returns to idle', async () => {
    const { loop, run } = build([]);

    await settle(loop, run);
    run.mockResolvedValueOnce(true);
    await jest.advanceTimersByTimeAsync(IDLE);
    expect(run).toHaveBeenCalledTimes(1);

    run.mockClear();
    await jest.advanceTimersByTimeAsync(HOLD);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(HOLD / BUSY - 1);
    expect(run.mock.calls.length).toBeLessThanOrEqual(HOLD / BUSY);

    run.mockClear();
    await jest.advanceTimersByTimeAsync(IDLE * 2);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('kick runs in 25 ms and several kicks in a row make one run', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    loop.kick();
    loop.kick();
    loop.kick();
    await jest.advanceTimersByTimeAsync(24);
    expect(run).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('keeps the busy pace after a kick for the hold window', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    loop.kick();
    await jest.advanceTimersByTimeAsync(25);
    run.mockClear();
    await jest.advanceTimersByTimeAsync(BUSY * 3);

    expect(run).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it('a kick during a run produces exactly one repetition and never two runs at once', async () => {
    let release: (value: boolean) => void = () => undefined;
    let concurrent = 0;
    let maxConcurrent = 0;
    const { loop, run } = build([
      async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        const value = await new Promise<boolean>((resolve) => {
          release = resolve;
        });

        concurrent -= 1;

        return value;
      },
    ]);

    loop.start();
    await jest.advanceTimersByTimeAsync(BUSY);
    expect(run).toHaveBeenCalledTimes(1);

    loop.kick();
    loop.kick();
    await jest.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);

    release(false);
    await jest.advanceTimersByTimeAsync(24);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxConcurrent).toBe(1);
    loop.stop();
  });

  it('hold brings the next run forward to the busy interval without running at once', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    await jest.advanceTimersByTimeAsync(IDLE - 3000);
    run.mockClear();
    loop.hold();
    await jest.advanceTimersByTimeAsync(BUSY - 1);
    expect(run).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('hold does not delay a run that is already closer', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    await jest.advanceTimersByTimeAsync(IDLE - 500);
    run.mockClear();
    loop.hold();
    await jest.advanceTimersByTimeAsync(500);

    expect(run).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('stop cancels the timer and ignores later kicks and holds', async () => {
    const { loop, run } = build();

    await settle(loop, run);
    loop.stop();
    loop.kick();
    loop.hold();
    await jest.advanceTimersByTimeAsync(IDLE * 3);

    expect(run).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not reschedule when stopped during a run', async () => {
    let release: (value: boolean) => void = () => undefined;
    const { loop, run } = build([
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    ]);

    loop.start();
    await jest.advanceTimersByTimeAsync(BUSY);
    loop.stop();
    release(true);
    await jest.advanceTimersByTimeAsync(IDLE * 2);

    expect(run).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('reports a failing run to onError and keeps going', async () => {
    const boom = new Error('boom');
    const { loop, run, onError } = build([
      () => {
        throw boom;
      },
    ]);

    loop.start();
    await jest.advanceTimersByTimeAsync(BUSY);
    expect(onError).toHaveBeenCalledWith(boom);

    await jest.advanceTimersByTimeAsync(BUSY);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('treats an idle interval below the busy interval as the busy interval', async () => {
    const { loop, run } = build(null, 500);

    await settle(loop, run);
    await jest.advanceTimersByTimeAsync(BUSY * 4);

    expect(run).toHaveBeenCalledTimes(4);
    loop.stop();
  });

  it('keeps a single pending timer and none after stop', () => {
    const { loop } = build();

    loop.start();
    expect(jest.getTimerCount()).toBe(1);
    loop.stop();
    expect(jest.getTimerCount()).toBe(0);
  });
});
