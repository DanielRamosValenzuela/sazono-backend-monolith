import { ActivitySignal } from './activity-signal';

describe('ActivitySignal', () => {
  it('delivers the kind to every subscriber, defaulting to kick', () => {
    const signal = new ActivitySignal();
    const first = jest.fn();
    const second = jest.fn();

    signal.on(first);
    signal.on(second);
    signal.emit();
    signal.emit('hold');

    expect(first.mock.calls).toEqual([['kick'], ['hold']]);
    expect(second.mock.calls).toEqual([['kick'], ['hold']]);
  });

  it('stops delivering after the returned unsubscribe runs', () => {
    const signal = new ActivitySignal();
    const handler = jest.fn();
    const off = signal.on(handler);

    signal.emit('kick');
    off();
    signal.emit('kick');

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('accepts any number of subscribers without warning', () => {
    const signal = new ActivitySignal();

    for (let index = 0; index < 25; index += 1) {
      signal.on(jest.fn());
    }

    expect(() => signal.emit()).not.toThrow();
  });

  it('keeps independent signals apart', () => {
    const first = new ActivitySignal();
    const second = new ActivitySignal();
    const handler = jest.fn();

    second.on(handler);
    first.emit();

    expect(handler).not.toHaveBeenCalled();
  });
});
