import { ipOnlyThrottleTracker } from './ip-throttle-tracker';

describe('ipOnlyThrottleTracker', () => {
  it('ignores the Authorization header so rotating Device tokens share one bucket', () => {
    const a = ipOnlyThrottleTracker({
      ip: '10.0.0.1',
      headers: { authorization: `Device ${'a'.repeat(40)}` },
    } as { ip?: string });
    const b = ipOnlyThrottleTracker({
      ip: '10.0.0.1',
      headers: { authorization: `Device ${'b'.repeat(40)}` },
    } as { ip?: string });

    expect(a).toBe('10.0.0.1');
    expect(b).toBe(a);
  });

  it('shares the bucket between ipv4 and its ipv4-mapped form', () => {
    expect(ipOnlyThrottleTracker({ ip: '::ffff:1.2.3.4' })).toBe('1.2.3.4');
  });

  it('groups ipv6 clients by their /64 prefix', () => {
    expect(ipOnlyThrottleTracker({ ip: '2001:db8:1:2:aaaa::1' })).toBe(
      ipOnlyThrottleTracker({ ip: '2001:db8:1:2:bbbb::2' }),
    );
    expect(ipOnlyThrottleTracker({ ip: '2001:db8:1:2:aaaa::1' })).not.toBe(
      ipOnlyThrottleTracker({ ip: '2001:db8:1:3:aaaa::1' }),
    );
  });

  it('falls back to unknown without an ip', () => {
    expect(ipOnlyThrottleTracker({})).toBe('unknown');
  });
});
