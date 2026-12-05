import { IntervalGate } from './interval-gate';

describe('IntervalGate', () => {
  it('allows the first call per key and blocks repeats inside the interval', () => {
    const gate = new IntervalGate(1000);

    expect(gate.allow('a', 0)).toBe(true);
    expect(gate.allow('a', 999)).toBe(false);
    expect(gate.allow('b', 999)).toBe(true);
    expect(gate.allow('a', 1000)).toBe(true);
  });
});
