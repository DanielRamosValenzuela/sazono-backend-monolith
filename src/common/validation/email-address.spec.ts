import { isEmailAddress, isMailFrom } from './email-address';

describe('isEmailAddress', () => {
  it('accepts ordinary addresses', () => {
    expect(isEmailAddress('hola@sazono.cl')).toBe(true);
    expect(isEmailAddress('a.b+c@sub.example.com')).toBe(true);
  });

  it('rejects malformed, multiline and oversized addresses', () => {
    expect(isEmailAddress('sin-arroba')).toBe(false);
    expect(isEmailAddress('a@b')).toBe(false);
    expect(isEmailAddress('a b@c.cl')).toBe(false);
    expect(isEmailAddress('a@c.cl\nbcc: x@y.cl')).toBe(false);
    expect(isEmailAddress('a@c.cl, b@c.cl')).toBe(false);
    expect(isEmailAddress(`${'a'.repeat(250)}@c.cl`)).toBe(false);
  });
});

describe('isMailFrom', () => {
  it('accepts a bare or named sender', () => {
    expect(isMailFrom('no-responder@sazono.cl')).toBe(true);
    expect(isMailFrom('Sazono <no-responder@sazono.cl>')).toBe(true);
  });

  it('rejects broken senders', () => {
    expect(isMailFrom('Sazono <no-responder>')).toBe(false);
    expect(isMailFrom('Sazono no-responder@sazono.cl')).toBe(false);
    expect(isMailFrom('Sazono <a@b.cl')).toBe(false);
    expect(isMailFrom(`${'x'.repeat(201)}@sazono.cl`)).toBe(false);
  });
});
