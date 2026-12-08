import { SchedulerRegistry } from '@nestjs/schedule';
import type { EmailWorkerService } from '../application/email-worker.service';
import type { MailConfigService } from '../application/mail-config.service';
import { MAIL_WORKER_JOB_NAME, MailScheduler } from './mail.scheduler';

function build(
  enabled: boolean,
  runOnce = jest.fn().mockResolvedValue({}),
  scheduled = enabled,
) {
  const registry = new SchedulerRegistry();
  const scheduler = new MailScheduler(
    registry,
    { runOnce } as unknown as EmailWorkerService,
    {
      workerEnabled: enabled,
      workerScheduled: scheduled,
      intervalMs: 60_000,
      batchSize: 10,
    } as unknown as MailConfigService,
  );

  return { registry, scheduler, runOnce };
}

describe('MailScheduler', () => {
  it('registers nothing when the worker is disabled', () => {
    const { registry, scheduler } = build(false);

    scheduler.onModuleInit();

    expect(registry.doesExist('interval', MAIL_WORKER_JOB_NAME)).toBe(false);
  });

  it('registers the interval even while mail is not configured yet and skips the tick until it is', async () => {
    const { registry, scheduler, runOnce } = build(
      false,
      jest.fn().mockResolvedValue({}),
      true,
    );

    scheduler.onModuleInit();
    await scheduler.tick();

    expect(registry.doesExist('interval', MAIL_WORKER_JOB_NAME)).toBe(true);
    expect(runOnce).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('registers the interval when enabled and removes it on destroy', () => {
    const { registry, scheduler } = build(true);

    scheduler.onModuleInit();
    expect(registry.doesExist('interval', MAIL_WORKER_JOB_NAME)).toBe(true);

    scheduler.onModuleDestroy();
    expect(registry.doesExist('interval', MAIL_WORKER_JOB_NAME)).toBe(false);
  });

  it('does not overlap two ticks and survives worker errors', async () => {
    let release: () => void = () => undefined;
    const runOnce = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { scheduler } = build(true, runOnce);

    const first = scheduler.tick();
    await scheduler.tick();
    expect(runOnce).toHaveBeenCalledTimes(1);
    release();
    await first;

    runOnce.mockRejectedValueOnce(new Error('boom'));
    runOnce.mockResolvedValueOnce(undefined);
    await expect(scheduler.tick()).resolves.toBeUndefined();
    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(runOnce).toHaveBeenCalledTimes(3);
  });

  it('kick runs one tick on the next turn when enabled', async () => {
    const { scheduler, runOnce } = build(true);

    scheduler.kick();
    expect(runOnce).not.toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));

    expect(runOnce).toHaveBeenCalledTimes(1);
  });

  it('kick does nothing when disabled', async () => {
    const { scheduler, runOnce } = build(false);

    scheduler.kick();
    await new Promise((resolve) => setImmediate(resolve));

    expect(runOnce).not.toHaveBeenCalled();
  });
});
