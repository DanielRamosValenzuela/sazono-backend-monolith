import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { PushNotificationService } from '../../notifications/application/push-notification.service';
import { printActivity } from '../domain/print-activity';
import { PrintWakeService } from './print-wake.service';
import type { PrintingConfigService } from './printing-config.service';

type Emitter = { listenerCount: (event: string) => number };

function build(jobs: object[] = []) {
  const findMany = jest.fn().mockResolvedValue(jobs);
  const sendDataToBranchRoles = jest.fn().mockResolvedValue(undefined);
  const service = new PrintWakeService(
    { printJob: { findMany } } as unknown as PrismaService,
    { sendDataToBranchRoles } as unknown as PushNotificationService,
    { wakePushEnabled: true } as unknown as PrintingConfigService,
  );
  const listeners = (branchId: string) =>
    (service as unknown as { emitter: Emitter }).emitter.listenerCount(
      branchId,
    );

  return { service, findMany, sendDataToBranchRoles, listeners };
}

describe('PrintWakeService', () => {
  const kicks = jest.fn();
  let off: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    kicks.mockClear();
    off = printActivity.on(kicks);
  });

  afterEach(() => {
    off();
    jest.useRealTimers();
  });

  it('notifyBranch wakes the waiters of the branch and emits a kick', async () => {
    const { service } = build();
    const waiting = service.waitFor('branch-1', 25000);
    const other = service.waitFor('branch-2', 25000);

    service.notifyBranch('branch-1');

    await expect(waiting).resolves.toBe(true);
    expect(kicks).toHaveBeenCalledTimes(1);
    expect(kicks).toHaveBeenCalledWith('kick');

    await jest.advanceTimersByTimeAsync(25000);
    await expect(other).resolves.toBe(false);
  });

  it('notifyBranch sends the wake push', () => {
    const { service, sendDataToBranchRoles } = build();

    service.notifyBranch('branch-1');

    expect(sendDataToBranchRoles).toHaveBeenCalledWith(
      'branch-1',
      ['KITCHEN', 'BAR'],
      { type: 'PRINT_WAKE', branchId: 'branch-1' },
    );
  });

  it('scan wakes the waiters for a new job but does not emit a kick', async () => {
    const { service } = build([
      { id: 'job-1', branchId: 'branch-1', nextAttemptAt: new Date(1000) },
    ]);
    const waiting = service.waitFor('branch-1', 25000);

    await expect(service.scan(new Date(2000))).resolves.toBe(1);

    await expect(waiting).resolves.toBe(true);
    expect(kicks).not.toHaveBeenCalled();
  });

  it('scan notifies a job only once', async () => {
    const { service } = build([
      { id: 'job-1', branchId: 'branch-1', nextAttemptAt: new Date(1000) },
    ]);

    await expect(service.scan(new Date(2000))).resolves.toBe(1);
    await expect(service.scan(new Date(3000))).resolves.toBe(0);
  });

  it('waitFor answers false on timeout and leaves no listeners', async () => {
    const { service, listeners } = build();
    const waiting = service.waitFor('branch-1', 5000);

    expect(listeners('branch-1')).toBe(1);
    await jest.advanceTimersByTimeAsync(5000);

    await expect(waiting).resolves.toBe(false);
    expect(listeners('branch-1')).toBe(0);
  });

  it('waitFor answers false on abort and leaves no listeners', async () => {
    const { service, listeners } = build();
    const controller = new AbortController();
    const waiting = service.waitFor('branch-1', 25000, controller.signal);

    controller.abort();

    await expect(waiting).resolves.toBe(false);
    expect(listeners('branch-1')).toBe(0);
  });

  it('waitFor answers false at once for a signal that is already aborted', async () => {
    const { service, listeners } = build();
    const waiting = service.waitFor('branch-1', 25000, AbortSignal.abort());

    await expect(waiting).resolves.toBe(false);
    expect(listeners('branch-1')).toBe(0);
  });

  it('waitFor answers true on a notification and leaves no listeners', async () => {
    const { service, listeners } = build();
    const controller = new AbortController();
    const waiting = service.waitFor('branch-1', 25000, controller.signal);

    service.notifyBranch('branch-1');

    await expect(waiting).resolves.toBe(true);
    expect(listeners('branch-1')).toBe(0);
    controller.abort();
  });
});
