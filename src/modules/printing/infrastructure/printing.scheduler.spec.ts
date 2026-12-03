import { SchedulerRegistry } from '@nestjs/schedule';
import type { PrintReconcilerService } from '../application/print-reconciler.service';
import type { PrintWakeService } from '../application/print-wake.service';
import type { PrintWorkerService } from '../application/print-worker.service';
import type { PrintingConfigService } from '../application/printing-config.service';
import { PrintingScheduler } from './printing.scheduler';

function build(hasServerPrinters: boolean) {
  const worker = {
    hasServerPrinters: jest.fn().mockResolvedValue(hasServerPrinters),
    runOnce: jest.fn().mockResolvedValue({}),
  };
  const wake = { scan: jest.fn().mockResolvedValue(0) };
  const scheduler = new PrintingScheduler(
    new SchedulerRegistry(),
    worker as unknown as PrintWorkerService,
    { runOnce: jest.fn() } as unknown as PrintReconcilerService,
    {
      workerEnabled: true,
      intervalMs: 2000,
      reconcileIntervalMs: 60000,
    } as unknown as PrintingConfigService,
    wake as unknown as PrintWakeService,
  );

  return { scheduler, worker, wake };
}

describe('PrintingScheduler', () => {
  it('scans for device jobs on every tick but skips the server claim without server printers', async () => {
    const { scheduler, worker, wake } = build(false);

    await scheduler.tick();
    await scheduler.tick();

    expect(wake.scan).toHaveBeenCalledTimes(2);
    expect(worker.runOnce).not.toHaveBeenCalled();
  });

  it('runs the server claim and the scan when server printers exist', async () => {
    const { scheduler, worker, wake } = build(true);

    await scheduler.tick();

    expect(worker.runOnce).toHaveBeenCalledTimes(1);
    expect(wake.scan).toHaveBeenCalledTimes(1);
  });

  it('does not overlap ticks and survives worker errors', async () => {
    const { scheduler, worker, wake } = build(true);
    let release: () => void = () => undefined;

    worker.runOnce.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = scheduler.tick();

    await scheduler.tick();
    expect(worker.runOnce).toHaveBeenCalledTimes(1);
    release();
    await first;

    worker.runOnce.mockRejectedValueOnce(new Error('boom'));
    await expect(scheduler.tick()).resolves.toBeUndefined();
    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(wake.scan).toHaveBeenCalledTimes(2);
  });
});
