import {
  SAVED_VIEW_FILTER_RULES,
  nameKeyOf,
  normalizeSavedViewFilters,
} from './saved-view-filters';

const UUID = '11111111-1111-4111-8111-111111111111';
const VALID: Record<string, string> = {
  cashierId: UUID,
  waiterId: UUID,
  tableId: UUID,
  zoneId: UUID,
  method: 'CASH,CARD',
  source: 'QR,STAFF',
  status: 'PAID_FULL,MIXED',
  weekdays: '1,2,7',
  timeFrom: '08:00',
  timeTo: '23:59',
  minTotal: '1000',
  maxTotal: '9999999999',
  minTip: '0',
  hasTip: 'true',
  q: 'mesa',
  productName: 'Pisco sour',
  categoryPath: 'Bebidas > Tragos',
};

describe('normalizeSavedViewFilters', () => {
  it('covers every filter rule with a valid sample', () => {
    expect(Object.keys(VALID).sort()).toEqual(
      Object.keys(SAVED_VIEW_FILTER_RULES).sort(),
    );
    expect(Object.keys(VALID)).toHaveLength(17);
  });

  it.each(Object.entries(VALID))('accepts %s', (key, value) => {
    expect(normalizeSavedViewFilters({ [key]: value })).toEqual({
      [key]: value,
    });
  });

  it.each([
    ['unknown key', { foo: 'x' }],
    ['constructor key', JSON.parse('{"constructor":"x"}') as unknown],
    ['__proto__ key', JSON.parse('{"__proto__":"x"}') as unknown],
    ['invalid uuid', { cashierId: 'no-uuid' }],
    ['hasTip maybe', { hasTip: 'maybe' }],
    ['time 25:00', { timeFrom: '25:00' }],
    ['negative total', { minTotal: '-1' }],
    ['11 digit total', { minTotal: '12345678901' }],
    ['q of 101 chars', { q: 'a'.repeat(101) }],
    ['number value', { minTotal: 5 }],
    ['nested value', { q: { a: 1 } }],
    ['array', ['q']],
    ['null', null],
    ['string', 'q'],
  ])('rejects %s', (_label, raw) => {
    expect(normalizeSavedViewFilters(raw)).toBeNull();
  });

  it('discards empty values and builds a new object', () => {
    const raw = { q: '   ', hasTip: '', method: 'CASH' };
    const result = normalizeSavedViewFilters(raw);

    expect(result).toEqual({ method: 'CASH' });
    expect(result).not.toBe(raw);
  });

  it('accepts an empty object', () => {
    expect(normalizeSavedViewFilters({})).toEqual({});
  });
});

describe('nameKeyOf', () => {
  it('trims and lowercases', () => {
    expect(nameKeyOf('  Con Propina ')).toBe('con propina');
  });
});
