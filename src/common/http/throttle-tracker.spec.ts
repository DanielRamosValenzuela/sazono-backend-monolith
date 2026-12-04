import { JwtService } from '@nestjs/jwt';
import { createThrottleTracker, throttleTracker } from './throttle-tracker';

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

describe('createThrottleTracker', () => {
  const secret = 's'.repeat(40);
  const signer = new JwtService({ secret });
  const tracker = createThrottleTracker(secret);
  const staff = (profileId: string, extra: Record<string, unknown> = {}) =>
    signer.sign({
      sub: `auth-${profileId}`,
      profileType: 'staff',
      profileId,
      restaurantId: 'restaurant-1',
      ...extra,
    });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it('keys authenticated staff by profile id so cashiers behind one NAT do not share a bucket', () => {
    const first = tracker({
      ip: '10.0.0.1',
      headers: bearer(staff('staff-1')),
    });
    const second = tracker({
      ip: '10.0.0.1',
      headers: bearer(staff('staff-2')),
    });

    expect(first).toBe('user:staff-1');
    expect(second).toBe('user:staff-2');
  });

  it('gives the same user one bucket from any address or token', () => {
    const a = tracker({ ip: '10.0.0.1', headers: bearer(staff('staff-1')) });
    const b = tracker({
      ip: '10.0.0.9',
      headers: bearer(staff('staff-1', { pwdAt: 1 })),
    });

    expect(a).toBe(b);
  });

  it('accepts the Bearer scheme in any case and with surrounding spaces', () => {
    const token = staff('staff-1');

    expect(
      tracker({
        ip: '1.2.3.4',
        headers: { authorization: ` bearer ${token} ` },
      }),
    ).toBe('user:staff-1');
  });

  it('falls back to the ip when there is no authentication', () => {
    expect(tracker({ ip: '1.2.3.4', headers: {} })).toBe('1.2.3.4');
    expect(tracker({ ip: '1.2.3.4' })).toBe('1.2.3.4');
    expect(tracker({})).toBe('unknown');
  });

  it('falls back to the ip for tokens that do not verify', () => {
    const expired = signer.sign(
      { sub: 'a', profileType: 'staff', profileId: 'staff-1' },
      { expiresIn: -10 },
    );
    const wrongSecret = new JwtService({ secret: 'x'.repeat(40) }).sign({
      sub: 'a',
      profileType: 'staff',
      profileId: 'staff-1',
    });
    const [header, payload, signature] = staff('staff-1').split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: 'a', profileId: 'staff-victim' }),
    ).toString('base64url');

    for (const token of [
      expired,
      wrongSecret,
      `${header}.${forgedPayload}.${signature}`,
      `${header}.${payload}.`,
      'a'.repeat(30),
    ]) {
      expect(tracker({ ip: '1.2.3.4', headers: bearer(token) })).toBe(
        '1.2.3.4',
      );
    }
  });

  it('does not key refresh tokens or tokens without a profile id', () => {
    const refresh = staff('staff-1', { type: 'refresh' });
    const anonymous = signer.sign({ sub: 'auth-1' });

    expect(tracker({ ip: '1.2.3.4', headers: bearer(refresh) })).toBe(
      '1.2.3.4',
    );
    expect(tracker({ ip: '1.2.3.4', headers: bearer(anonymous) })).toBe(
      '1.2.3.4',
    );
  });

  it('keeps keying unauthenticated and device requests as before', () => {
    expect(
      tracker({
        ip: '10.0.0.1',
        headers: { authorization: `Device ${'a'.repeat(43)}` },
      }),
    ).toMatch(/^device:[0-9a-f]{32}$/);
    expect(tracker({ ip: '::ffff:1.2.3.4' })).toBe('1.2.3.4');
    expect(tracker({ ip: '2001:db8:1:2::1' })).toBe('2001:db8:1:2::/64');
  });

  it('does not let a token hide an unrelated bucket: two users behind one ip stay apart from anonymous callers', () => {
    const anonymous = tracker({ ip: '10.0.0.1', headers: {} });
    const user = tracker({ ip: '10.0.0.1', headers: bearer(staff('staff-1')) });

    expect(anonymous).not.toBe(user);
  });
});
