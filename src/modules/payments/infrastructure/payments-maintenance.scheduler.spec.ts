import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import type { CheckPaymentIntegrityService } from '../application/check-payment-integrity.service';
import type { PurgePaymentWebhookEventsService } from '../application/purge-payment-webhook-events.service';
import { PaymentsMaintenanceScheduler } from './payments-maintenance.scheduler';

describe('PaymentsMaintenanceScheduler', () => {
  const addInterval = jest.fn();
  const checkExecute = jest.fn();
  const purgeExecute = jest.fn();
  let errorSpy: jest.SpyInstance;

  const build = (config: Record<string, unknown> = {}) =>
    new PaymentsMaintenanceScheduler(
      {
        addInterval,
        deleteInterval: jest.fn(),
        doesExist: jest.fn(),
      } as unknown as SchedulerRegistry,
      { execute: checkExecute } as unknown as CheckPaymentIntegrityService,
      { execute: purgeExecute } as unknown as PurgePaymentWebhookEventsService,
      { get: (name: string) => config[name] } as unknown as ConfigService,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    checkExecute.mockResolvedValue({ ok: true, findings: [] });
    purgeExecute.mockResolvedValue(0);
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('is disabled under NODE_ENV=test', () => {
    build({ NODE_ENV: 'test' }).onModuleInit();

    expect(addInterval).not.toHaveBeenCalled();
  });

  it('is disabled when PAYMENTS_MAINTENANCE_ENABLED is false', () => {
    build({
      NODE_ENV: 'production',
      PAYMENTS_MAINTENANCE_ENABLED: false,
    }).onModuleInit();

    expect(addInterval).not.toHaveBeenCalled();
  });

  it('runs both jobs every six hours', async () => {
    build({ NODE_ENV: 'production' }).onModuleInit();

    expect(addInterval).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

    expect(checkExecute).toHaveBeenCalledWith({ windowDays: 2 });
    expect(purgeExecute).toHaveBeenCalledTimes(1);
  });

  it('logs every violated invariant at error level with a stable marker', async () => {
    checkExecute.mockResolvedValue({
      ok: false,
      findings: [
        { code: 'BILL_REMAINING_MISMATCH', count: 2, sampleIds: ['a', 'b'] },
        { code: 'PAYMENT_REFUND_EXCEEDS_AMOUNT', count: 0, sampleIds: [] },
      ],
    });

    await build().run();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'payment_integrity_violation: BILL_REMAINING_MISMATCH count=2 sample=a,b',
    );
  });

  it('still purges when the integrity check fails, and never throws', async () => {
    checkExecute.mockRejectedValue(new Error('pool timeout'));

    await expect(build().run()).resolves.toBeUndefined();

    expect(purgeExecute).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('pool timeout'),
    );
  });

  it('keeps the integrity result when the purge fails', async () => {
    purgeExecute.mockRejectedValue(new Error('boom'));

    await expect(build().run()).resolves.toBeUndefined();

    expect(checkExecute).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});
