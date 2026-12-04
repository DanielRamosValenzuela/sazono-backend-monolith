import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { PrintReconcilerService } from '../application/print-reconciler.service';
import type { PrintWakeService } from '../application/print-wake.service';
import type { PrintWorkerService } from '../application/print-worker.service';
import type { PrintingConfigService } from '../application/printing-config.service';
import { printActivity } from '../domain/print-activity';
import {
  PRINTING_BUSY_HOLD_MS,
  PRINTING_RECONCILER_JOB_NAME,
  PrintingScheduler,
} from './printing.scheduler';

function build(
  hasServerPrinters: boolean,
  overrides: Record<string, unknown> = {},
) {
  const worker = {
    hasServerPrinters: jest.fn().mockResolvedValue(hasServerPrinters),
    runOnce: jest.fn().mockResolvedValue({ claimed: 0 }),
  };
  const wake = { scan: jest.fn().mockResolvedValue(0) };
  const reconciler = { runOnce: jest.fn().mockResolvedValue(undefined) };
  const registry = new SchedulerRegistry();
  const scheduler = new PrintingScheduler(
    registry,
    worker as unknown as PrintWorkerService,
    reconciler as unknown as PrintReconcilerService,
    {
      workerEnabled: true,
      intervalMs: 2000,
      idleIntervalMs: 10000,
      reconcileIntervalMs: 60000,
      ...overrides,
    } as unknown as PrintingConfigService,
    wake as unknown as PrintWakeService,
  );

  return { scheduler, worker, wake, reconciler, registry };
}

describe('PrintingScheduler tick', () => {
  it('only scans without server printers and answers true only when the scan woke someone', async () => {
    const { scheduler, worker, wake } = build(false);

    await expect(scheduler.tick()).resolves.toBe(false);
    wake.scan.mockResolvedValueOnce(2);
    await expect(scheduler.tick()).resolves.toBe(true);

    expect(wake.scan).toHaveBeenCalledTimes(2);
    expect(worker.runOnce).not.toHaveBeenCalled();
  });

  it('claims for the server and scans, answering true when something was claimed', async () => {
    const { scheduler, worker, wake } = build(true);

    await expect(scheduler.tick()).resolves.toBe(false);
    worker.runOnce.mockResolvedValueOnce({ claimed: 3 });
    await expect(scheduler.tick()).resolves.toBe(true);

    expect(worker.runOnce).toHaveBeenCalledTimes(2);
    expect(wake.scan).toHaveBeenCalledTimes(2);
  });

  it('logs a worker error and answers false', async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { scheduler, worker } = build(true);

    worker.runOnce.mockRejectedValueOnce(new Error('boom'));

    await expect(scheduler.tick()).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('boom'));
    errorSpy.mockRestore();
  });
});

describe('PrintingScheduler loop', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ticks every idle interval at rest, goes busy for a minute after work and returns to rest', async () => {
    const { scheduler, wake } = build(false);

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(PRINTING_BUSY_HOLD_MS);
    wake.scan.mockClear();

    await jest.advanceTimersByTimeAsync(30000);
    expect(wake.scan).toHaveBeenCalledTimes(3);

    wake.scan.mockResolvedValueOnce(1);
    await jest.advanceTimersByTimeAsync(10000);
    wake.scan.mockClear();
    await jest.advanceTimersByTimeAsync(PRINTING_BUSY_HOLD_MS);
    expect(wake.scan.mock.calls.length).toBeGreaterThanOrEqual(29);

    wake.scan.mockClear();
    await jest.advanceTimersByTimeAsync(20000);
    expect(wake.scan).toHaveBeenCalledTimes(2);
    scheduler.onModuleDestroy();
  });

  it('runs a tick about 25 ms after a kick', async () => {
    const { scheduler, wake } = build(false);

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(PRINTING_BUSY_HOLD_MS);
    wake.scan.mockClear();

    printActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(24);
    expect(wake.scan).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(wake.scan).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
  });

  it('a hold brings the next tick to the busy interval without running at once', async () => {
    const { scheduler, wake } = build(false);

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(PRINTING_BUSY_HOLD_MS);
    await jest.advanceTimersByTimeAsync(5000);
    wake.scan.mockClear();

    printActivity.emit('hold');
    expect(wake.scan).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1999);
    expect(wake.scan).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(wake.scan).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
  });

  it('registers the reconciler interval and removes it on destroy with no timers left', async () => {
    const { scheduler, reconciler, registry } = build(false);

    scheduler.onModuleInit();
    expect(registry.doesExist('interval', PRINTING_RECONCILER_JOB_NAME)).toBe(
      true,
    );

    await jest.advanceTimersByTimeAsync(60000);
    expect(reconciler.runOnce).toHaveBeenCalledTimes(1);

    scheduler.onModuleDestroy();
    expect(registry.doesExist('interval', PRINTING_RECONCILER_JOB_NAME)).toBe(
      false,
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('unsubscribes from the activity signal on destroy', async () => {
    const { scheduler, wake } = build(false);

    scheduler.onModuleInit();
    scheduler.onModuleDestroy();
    wake.scan.mockClear();

    printActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(10000);

    expect(wake.scan).not.toHaveBeenCalled();
  });

  it('does nothing when the worker is disabled', async () => {
    const { scheduler, wake, registry } = build(false, {
      workerEnabled: false,
    });

    scheduler.onModuleInit();
    printActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(20000);

    expect(wake.scan).not.toHaveBeenCalled();
    expect(registry.doesExist('interval', PRINTING_RECONCILER_JOB_NAME)).toBe(
      false,
    );
  });

  it('does not overlap reconciler runs', async () => {
    const { scheduler, reconciler } = build(false);
    let release: () => void = () => undefined;

    reconciler.runOnce.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = scheduler.reconcile();

    await scheduler.reconcile();
    expect(reconciler.runOnce).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});
