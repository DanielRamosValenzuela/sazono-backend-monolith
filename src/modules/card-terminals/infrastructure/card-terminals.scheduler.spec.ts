import type { CardTerminalsConfigService } from '../application/card-terminals-config.service';
import type { TerminalChargeReconcilerService } from '../application/terminal-charge-reconciler.service';
import { cardTerminalActivity } from '../domain/card-terminal-activity';
import {
  CARD_TERMINALS_BUSY_HOLD_MS,
  CardTerminalsScheduler,
} from './card-terminals.scheduler';

function build(workerEnabled = true) {
  const runOnce = jest.fn().mockResolvedValue(0);
  const scheduler = new CardTerminalsScheduler(
    { runOnce } as unknown as TerminalChargeReconcilerService,
    {
      workerEnabled,
      intervalMs: 4000,
      idleIntervalMs: 20000,
    } as unknown as CardTerminalsConfigService,
  );

  return { scheduler, runOnce };
}

describe('CardTerminalsScheduler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('polls every 20 seconds without charges once the start window passed', async () => {
    const { scheduler, runOnce } = build();

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(CARD_TERMINALS_BUSY_HOLD_MS);
    runOnce.mockClear();

    await jest.advanceTimersByTimeAsync(60000);

    expect(runOnce).toHaveBeenCalledTimes(3);
    scheduler.onModuleDestroy();
  });

  it('polls every 4 seconds while charges exist and for 30 seconds after the last one', async () => {
    const { scheduler, runOnce } = build();

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(CARD_TERMINALS_BUSY_HOLD_MS);
    runOnce.mockClear();
    runOnce.mockResolvedValueOnce(1);
    await jest.advanceTimersByTimeAsync(2000);
    expect(runOnce).toHaveBeenCalledTimes(1);

    runOnce.mockClear();
    await jest.advanceTimersByTimeAsync(CARD_TERMINALS_BUSY_HOLD_MS);
    expect(runOnce).toHaveBeenCalledTimes(7);

    runOnce.mockClear();
    await jest.advanceTimersByTimeAsync(40000);
    expect(runOnce).toHaveBeenCalledTimes(2);
    scheduler.onModuleDestroy();
  });

  it('runs about 25 ms after a kick', async () => {
    const { scheduler, runOnce } = build();

    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(CARD_TERMINALS_BUSY_HOLD_MS);
    runOnce.mockClear();

    cardTerminalActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(24);
    expect(runOnce).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(runOnce).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
  });

  it('logs a failing run and keeps polling', async () => {
    const { scheduler, runOnce } = build();

    runOnce.mockRejectedValueOnce(new Error('db down'));
    scheduler.onModuleInit();
    await jest.advanceTimersByTimeAsync(8000);

    expect(runOnce.mock.calls.length).toBeGreaterThanOrEqual(2);
    scheduler.onModuleDestroy();
  });

  it('leaves no timers and no subscription after destroy', async () => {
    const { scheduler, runOnce } = build();

    scheduler.onModuleInit();
    scheduler.onModuleDestroy();
    cardTerminalActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(60000);

    expect(runOnce).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does nothing when the worker is disabled', async () => {
    const { scheduler, runOnce } = build(false);

    scheduler.onModuleInit();
    cardTerminalActivity.emit('kick');
    await jest.advanceTimersByTimeAsync(60000);

    expect(runOnce).not.toHaveBeenCalled();
  });
});
