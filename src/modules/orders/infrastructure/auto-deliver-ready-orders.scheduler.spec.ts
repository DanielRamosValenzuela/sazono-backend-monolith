import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import type { AutoDeliverReadyOrdersService } from '../application/auto-deliver-ready-orders.service';
import { AUTO_DELIVER_SWEEP_INTERVAL_MS } from '../domain/auto-delivery';
import { AutoDeliverReadyOrdersScheduler } from './auto-deliver-ready-orders.scheduler';

describe('AutoDeliverReadyOrdersScheduler', () => {
  const addIntervalMock = jest.fn();
  const deleteIntervalMock = jest.fn();
  const doesExistMock = jest.fn();
  const executeMock = jest.fn();
  const configGetMock = jest.fn();
  const scheduler = new AutoDeliverReadyOrdersScheduler(
    {
      addInterval: addIntervalMock,
      deleteInterval: deleteIntervalMock,
      doesExist: doesExistMock,
    } as unknown as SchedulerRegistry,
    { execute: executeMock } as unknown as AutoDeliverReadyOrdersService,
    { get: configGetMock } as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    configGetMock.mockReturnValue(true);
    jest.useFakeTimers();
  });

  afterEach(() => jest.useRealTimers());

  it('registers an interval that sweeps and survives errors', async () => {
    executeMock.mockRejectedValueOnce(new Error('db down'));
    executeMock.mockResolvedValue(0);
    scheduler.onModuleInit();

    expect(addIntervalMock).toHaveBeenCalledWith(
      'ready-orders-auto-deliver',
      expect.anything(),
    );

    await jest.advanceTimersByTimeAsync(AUTO_DELIVER_SWEEP_INTERVAL_MS * 2);

    expect(executeMock).toHaveBeenCalledTimes(2);
    clearInterval(addIntervalMock.mock.calls[0][1] as NodeJS.Timeout);
  });

  it('does not start a sweep while the previous one is still running', async () => {
    let finish: (value: number) => void = () => undefined;
    executeMock.mockReturnValue(
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    );
    scheduler.onModuleInit();

    await jest.advanceTimersByTimeAsync(AUTO_DELIVER_SWEEP_INTERVAL_MS * 3);

    expect(executeMock).toHaveBeenCalledTimes(1);

    finish(0);
    await jest.advanceTimersByTimeAsync(AUTO_DELIVER_SWEEP_INTERVAL_MS);

    expect(executeMock).toHaveBeenCalledTimes(2);
    clearInterval(addIntervalMock.mock.calls[0][1] as NodeJS.Timeout);
  });

  it('does not register the interval when the flag is off', () => {
    configGetMock.mockReturnValue(false);

    scheduler.onModuleInit();

    expect(configGetMock).toHaveBeenCalledWith(
      'READY_ORDERS_AUTO_DELIVER_ENABLED',
    );
    expect(addIntervalMock).not.toHaveBeenCalled();
  });

  it('removes the interval on destroy only when registered', () => {
    doesExistMock.mockReturnValue(true);
    scheduler.onModuleDestroy();
    expect(deleteIntervalMock).toHaveBeenCalledWith(
      'ready-orders-auto-deliver',
    );

    deleteIntervalMock.mockClear();
    doesExistMock.mockReturnValue(false);
    scheduler.onModuleDestroy();
    expect(deleteIntervalMock).not.toHaveBeenCalled();
  });
});
