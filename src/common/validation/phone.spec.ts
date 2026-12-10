import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IsContactPhone, normalizeContactPhone } from './phone';

class Body {
  @IsContactPhone()
  contactPhone?: string;
}

const check = async (value: unknown) => {
  const instance = plainToInstance(Body, { contactPhone: value });

  return {
    instance,
    fields: (await validate(instance)).map((error) => error.property),
  };
};

describe('normalizeContactPhone', () => {
  it.each([
    ['+56912345678', '+56912345678'],
    ['+56 9 1234 5678', '+56912345678'],
    ['+56 (9) 1234-5678', '+56912345678'],
    ['56 9 1234 5678', '+56912345678'],
    ['56912345678', '+56912345678'],
    ['9 1234 5678', '+56912345678'],
    ['9-1234-5678', '+56912345678'],
    ['912345678', '+56912345678'],
    ['(2) 2345 6789', '+56223456789'],
    ['41 234 5678', '+56412345678'],
    ['0056 9 1234 5678', '+56912345678'],
    ['  +56912345678  ', '+56912345678'],
  ])('turns the Chilean number %s into %s', (input, expected) => {
    expect(normalizeContactPhone(input)).toBe(expected);
  });

  it.each([
    ['+1 (415) 555-0132', '+14155550132'],
    ['+54 11 5555-1234', '+541155551234'],
    ['+44 20 7946 0958', '+442079460958'],
    ['001 415 555 0132', '+14155550132'],
  ])('keeps the foreign number %s as %s', (input, expected) => {
    expect(normalizeContactPhone(input)).toBe(expected);
  });

  it('keeps the digits of a number that is not recognisably Chilean', () => {
    expect(normalizeContactPhone('2345 6789')).toBe('23456789');
    expect(normalizeContactPhone('15551234567')).toBe('15551234567');
  });

  it('is idempotent', () => {
    for (const input of [
      '9 1234 5678',
      '+1 (415) 555-0132',
      '2345 6789',
      '001234',
      '0012345',
    ]) {
      const once = normalizeContactPhone(input);

      expect(normalizeContactPhone(once)).toBe(once);
    }
  });

  it.each([
    ['001234', '001234'],
    ['0012345', '0012345'],
    ['000000', '000000'],
    ['00123456', '+123456'],
  ])(
    'keeps %s storable when the 00 prefix leaves few digits',
    async (input, expected) => {
      const stored = normalizeContactPhone(input);

      expect(stored).toBe(expected);
      expect(stored!.length).toBeGreaterThanOrEqual(6);
      expect(stored!.length).toBeLessThanOrEqual(32);
      expect((await check(stored)).fields).toEqual([]);
    },
  );

  it.each([
    null,
    undefined,
    '',
    '   ',
    '---',
    '()',
    '+',
    'abc',
    'sazono',
    'a@b.cl',
  ])('returns null for %j', (input) => {
    expect(normalizeContactPhone(input)).toBeNull();
  });
});

describe('IsContactPhone', () => {
  it.each([
    '+56912345678',
    '+56 9 1234 5678',
    '9 1234-5678',
    '(2) 2345 6789',
    '+1 (415) 555-0132',
    '',
  ])('accepts %j', async (value) => {
    expect((await check(value)).fields).toEqual([]);
  });

  it('trims the value and turns whitespace into the empty string', async () => {
    expect((await check('  +56912345678 ')).instance.contactPhone).toBe(
      '+56912345678',
    );
    expect((await check('   ')).instance.contactPhone).toBe('');
  });

  it.each([
    'abc',
    'not-a-phone <b>',
    '12345',
    '------',
    '()()()',
    '+56'.padEnd(40, '1'),
    '+56 9 1234 5678 ext 3',
    42,
    {},
  ])('rejects %j', async (value) => {
    expect((await check(value)).fields).toEqual(['contactPhone']);
  });
});
