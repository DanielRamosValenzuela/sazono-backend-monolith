import { qrTokenThrottleTracker } from './qr-token-throttle-tracker';

describe('qrTokenThrottleTracker', () => {
  it('separates two tables seen from the same client address', () => {
    const a = qrTokenThrottleTracker({
      ip: '10.0.0.1',
      params: { qrToken: 'table-a' },
    });
    const b = qrTokenThrottleTracker({
      ip: '10.0.0.1',
      params: { qrToken: 'table-b' },
    });

    expect(a).toBe('10.0.0.1|table-a');
    expect(b).not.toBe(a);
  });

  it('separates two clients pointing at the same table', () => {
    const a = qrTokenThrottleTracker({
      ip: '10.0.0.1',
      params: { qrToken: 'table-a' },
    });
    const b = qrTokenThrottleTracker({
      ip: '10.0.0.2',
      params: { qrToken: 'table-a' },
    });

    expect(b).not.toBe(a);
  });

  it('uses the participant token when the route has no QR token', () => {
    expect(
      qrTokenThrottleTracker({
        ip: '10.0.0.1',
        params: { participantToken: 'part-1' },
      }),
    ).toBe('10.0.0.1|part-1');
  });

  it('ignores the Authorization header so rotating tokens do not reset the counter', () => {
    const request = (token: string) =>
      ({
        ip: '10.0.0.1',
        params: { qrToken: 'table-a' },
        headers: { authorization: `Device ${token.repeat(40)}` },
      }) as unknown as Parameters<typeof qrTokenThrottleTracker>[0];

    expect(qrTokenThrottleTracker(request('a'))).toBe(
      qrTokenThrottleTracker(request('b')),
    );
  });

  it('groups the ipv6 clients of one /64 together', () => {
    expect(
      qrTokenThrottleTracker({
        ip: '2001:db8:1:2:aaaa::1',
        params: { qrToken: 'table-a' },
      }),
    ).toBe(
      qrTokenThrottleTracker({
        ip: '2001:db8:1:2:bbbb::2',
        params: { qrToken: 'table-a' },
      }),
    );
  });

  it('falls back to unknown client and a dash when nothing identifies them', () => {
    expect(qrTokenThrottleTracker({})).toBe('unknown|-');
  });
});
