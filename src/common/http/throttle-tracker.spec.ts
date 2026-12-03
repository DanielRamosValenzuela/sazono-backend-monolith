import { throttleTracker } from './throttle-tracker';

const token = 'a'.repeat(43);

describe('throttleTracker', () => {
  it('keys device requests by token hash so devices behind one proxy do not share a bucket', () => {
    const a = throttleTracker({
      ip: '10.0.0.1',
      headers: { authorization: `Device ${token}` },
    });
    const b = throttleTracker({
      ip: '10.0.0.1',
      headers: { authorization: `Device ${'b'.repeat(43)}` },
    });

    expect(a).toMatch(/^device:[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(token);
  });

  it('falls back to the ip for pairing and every other route', () => {
    expect(throttleTracker({ ip: '1.2.3.4', headers: {} })).toBe('1.2.3.4');
    expect(
      throttleTracker({
        ip: '1.2.3.4',
        headers: { authorization: 'Bearer xyz' },
      }),
    ).toBe('1.2.3.4');
    expect(throttleTracker({})).toBe('unknown');
  });

  it('strips the ipv4-mapped prefix so both notations share a bucket', () => {
    expect(throttleTracker({ ip: '::ffff:1.2.3.4' })).toBe('1.2.3.4');
    expect(throttleTracker({ ip: '::FFFF:1.2.3.4' })).toBe(
      throttleTracker({ ip: '1.2.3.4' }),
    );
  });

  it('groups ipv6 clients by their /64 prefix', () => {
    const a = throttleTracker({ ip: '2001:db8:1:2:aaaa:bbbb:cccc:dddd' });
    const b = throttleTracker({ ip: '2001:0db8:0001:0002::1' });
    const c = throttleTracker({ ip: '2001:db8:1:3::1' });

    expect(a).toBe('2001:db8:1:2::/64');
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(throttleTracker({ ip: '::1' })).toBe('0:0:0:0::/64');
    expect(throttleTracker({ ip: '2001:db8::5' })).toBe('2001:db8:0:0::/64');
    expect(throttleTracker({ ip: 'fe80::1%eth0' })).toBe('fe80:0:0:0::/64');
  });
});
