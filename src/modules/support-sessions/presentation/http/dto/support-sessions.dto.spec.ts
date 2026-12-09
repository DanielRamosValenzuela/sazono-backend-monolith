import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ListSupportSessionsQueryDto,
  StartSupportSessionDto,
} from './support-sessions.dto';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';

const errorsOf = async (dto: object) =>
  (await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).map(
    (error) => error.property,
  );

const start = (overrides: Record<string, unknown> = {}) =>
  plainToInstance(StartSupportSessionDto, {
    restaurantId: RESTAURANT_ID,
    reason: 'Cliente reporta caja descuadrada',
    ...overrides,
  });

describe('StartSupportSessionDto', () => {
  it('accepts a uuid and a reason, trimming the reason', async () => {
    const dto = start({ reason: '   Cliente reporta caja descuadrada  ' });

    expect(await errorsOf(dto)).toEqual([]);
    expect(dto.reason).toBe('Cliente reporta caja descuadrada');
  });

  it('measures the reason after trimming: 9 real characters padded with spaces fail', async () => {
    expect(await errorsOf(start({ reason: '   123456789   ' }))).toEqual([
      'reason',
    ]);
    expect(await errorsOf(start({ reason: '  1234567890  ' }))).toEqual([]);
  });

  it('counts characters like the database check (char_length): an astral character is one character', async () => {
    expect(await errorsOf(start({ reason: '😀'.repeat(5) }))).toEqual([
      'reason',
    ]);
    expect(await errorsOf(start({ reason: '😀'.repeat(9) }))).toEqual([
      'reason',
    ]);
    expect(await errorsOf(start({ reason: '😀'.repeat(10) }))).toEqual([]);
    expect(await errorsOf(start({ reason: '😀'.repeat(500) }))).toEqual([]);
    expect(await errorsOf(start({ reason: '😀'.repeat(501) }))).toEqual([
      'reason',
    ]);
  });

  it('accepts exactly 10 and 500 characters and rejects 501', async () => {
    expect(await errorsOf(start({ reason: 'a'.repeat(10) }))).toEqual([]);
    expect(await errorsOf(start({ reason: 'a'.repeat(500) }))).toEqual([]);
    expect(await errorsOf(start({ reason: 'a'.repeat(501) }))).toEqual([
      'reason',
    ]);
  });

  it.each([
    ['a missing reason', { reason: undefined }, 'reason'],
    ['an empty reason', { reason: '' }, 'reason'],
    ['a numeric reason', { reason: 1234567890 }, 'reason'],
    ['a missing restaurantId', { restaurantId: undefined }, 'restaurantId'],
    [
      'a restaurantId that is not a uuid',
      { restaurantId: 'abc' },
      'restaurantId',
    ],
  ])('rejects %s', async (_label, overrides, property) => {
    expect(await errorsOf(start(overrides))).toEqual([property]);
  });

  it('rejects unknown properties', async () => {
    expect(await errorsOf(start({ expiresIn: '8h' }))).toEqual(['expiresIn']);
  });
});

describe('ListSupportSessionsQueryDto', () => {
  const query = (raw: Record<string, unknown>) =>
    plainToInstance(ListSupportSessionsQueryDto, raw, {
      enableImplicitConversion: true,
    });

  it('accepts no filters, a restaurant and a limit up to 50', async () => {
    expect(await errorsOf(query({}))).toEqual([]);
    expect(
      await errorsOf(query({ restaurantId: RESTAURANT_ID, limit: '50' })),
    ).toEqual([]);
  });

  it.each([
    ['a limit of 0', { limit: '0' }],
    ['a limit over 50', { limit: '51' }],
    ['a non numeric limit', { limit: 'diez' }],
    ['a restaurantId that is not a uuid', { restaurantId: 'abc' }],
  ])('rejects %s', async (_label, raw) => {
    expect((await errorsOf(query(raw))).length).toBe(1);
  });
});
