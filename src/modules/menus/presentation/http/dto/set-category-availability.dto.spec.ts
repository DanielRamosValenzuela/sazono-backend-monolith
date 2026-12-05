import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetCategoryAvailabilityDto } from './menus.dto';

const failuresOf = async (payload: Record<string, unknown>) => {
  const errors = await validate(
    plainToInstance(SetCategoryAvailabilityDto, payload, {
      enableImplicitConversion: true,
    }),
    { whitelist: true, forbidNonWhitelisted: true },
  );

  return JSON.stringify(errors);
};

describe('SetCategoryAvailabilityDto', () => {
  it.each([
    ['null removes the window', { availability: null }],
    [
      'a full window',
      { availability: { days: [1, 2], from: '07:00', until: '12:00' } },
    ],
    ['null keys', { availability: { days: null, from: null, until: null } }],
    ['only days', { availability: { days: [6, 7] } }],
    ['only hours', { availability: { from: '00:00', until: '23:59' } }],
    ['an empty object (the service rejects it)', { availability: {} }],
  ])('accepts %s', async (_label, payload) => {
    expect(await failuresOf(payload)).toBe('[]');
  });

  it('rejects a body without the availability key', async () => {
    expect(await failuresOf({})).toContain('availability');
  });

  it('rejects availability set to undefined', async () => {
    expect(await failuresOf({ availability: undefined })).toContain(
      'availability',
    );
  });

  it.each([
    ['a string', 'x'],
    ['an array', []],
    ['a number', 3],
  ])('rejects %s instead of an object', async (_label, availability) => {
    expect(await failuresOf({ availability })).toContain('availability');
  });

  it.each([
    ['day 0', { days: [0] }],
    ['day 8', { days: [8] }],
    ['repeated days', { days: [1, 1] }],
    ['an empty days array', { days: [] }],
    ['more than seven days', { days: [1, 2, 3, 4, 5, 6, 7, 1] }],
    ['fractional days', { days: [1.5] }],
    ['days that are not an array', { days: 3 }],
    ['24:00', { from: '24:00', until: '12:00' }],
    ['a one digit hour', { from: '7:00', until: '12:00' }],
    ['a text time', { from: 'abc', until: '12:00' }],
    ['seconds', { from: '07:00:00', until: '12:00' }],
    ['an unknown key', { days: [1], extra: true }],
  ])('rejects %s', async (_label, availability) => {
    expect(await failuresOf({ availability })).not.toBe('[]');
  });
});
