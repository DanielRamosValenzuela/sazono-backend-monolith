import { Logger } from '@nestjs/common';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import type { BranchPulseHub } from './branch-pulse.hub';
import { BranchPulseListener } from './branch-pulse.listener';

describe('BranchPulseListener', () => {
  let hub: { bump: jest.Mock };
  let listener: BranchPulseListener;

  beforeEach(() => {
    hub = { bump: jest.fn() };
    listener = new BranchPulseListener(hub as unknown as BranchPulseHub);
  });

  it.each([
    ['onOrderCreated', { orderId: 'o', branchId: 'b1' }, ['kitchen', 'floor']],
    [
      'onStationTicketStatusChanged',
      {
        branchId: 'b1',
        stationTicketId: 't',
        orderId: 'o',
        status: 'IN_PROGRESS',
        previousStatus: 'PENDING',
      },
      ['kitchen', 'floor'],
    ],
    [
      'onStationTicketReported',
      { branchId: 'b1', stationTicketId: 't' },
      ['kitchen'],
    ],
    [
      'onOrderCancelled',
      { orderId: 'o', branchId: 'b1' },
      ['kitchen', 'floor'],
    ],
    ['onTableAssistanceRequested', { branchId: 'b1', tableId: 'x' }, ['floor']],
    [
      'onTableAssistanceAcknowledged',
      { branchId: 'b1', tableId: 'x' },
      ['floor'],
    ],
    ['onStaffAlertCreated', { alertId: 'a', branchId: 'b1' }, ['alerts']],
  ] as const)('maps %s to its topics', (method, event, topics) => {
    (listener[method] as (payload: unknown) => void)(event);

    expect(hub.bump).toHaveBeenCalledTimes(1);
    expect(hub.bump).toHaveBeenCalledWith('b1', topics);
  });

  it('relays the topics of the generic bump event and drops invalid ones', () => {
    listener.onBranchPulseBump({
      branchId: 'b1',
      topics: ['floor', 'nope', 'alerts'] as never,
    });

    expect(hub.bump).toHaveBeenCalledWith('b1', ['floor', 'alerts']);
  });

  it('survives a generic bump without a topics array', () => {
    listener.onBranchPulseBump({ branchId: 'b1' } as never);

    expect(hub.bump).toHaveBeenCalledWith('b1', []);
  });

  it('does not propagate an error thrown by the hub', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    hub.bump.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() =>
      listener.onOrderCreated({ orderId: 'o', branchId: 'b1' }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('boom');

    warn.mockRestore();
  });

  it('subscribes to every event of the matrix', () => {
    const names = [
      'order.created',
      'station-ticket.status-changed',
      'station-ticket.reported',
      'order.cancelled',
      'table-assistance.requested',
      'table-assistance.acknowledged',
      'staff-alert.created',
      'branch-pulse.bump',
    ];
    const prototype = BranchPulseListener.prototype as unknown as Record<
      string,
      object
    >;
    const subscribed = Object.getOwnPropertyNames(prototype)
      .filter((key) => key !== 'constructor' && key !== 'bump')
      .flatMap(
        (key) =>
          Reflect.getMetadata(
            EVENT_LISTENER_METADATA,
            prototype[key],
          ) as Array<{
            event: string;
          }>,
      )
      .map((meta) => meta.event);

    expect(subscribed.sort()).toEqual([...names].sort());
  });
});
