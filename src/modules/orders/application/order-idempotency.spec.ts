import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  assertSameOrderPayload,
  parseOrderIdempotencyKey,
} from './order-idempotency';

describe('parseOrderIdempotencyKey', () => {
  it('accepts a missing header and a valid key', () => {
    expect(parseOrderIdempotencyKey(undefined)).toBeUndefined();
    expect(parseOrderIdempotencyKey('order:abc-123_.45')).toBe(
      'order:abc-123_.45',
    );
  });

  it.each(['', 'short', 'x'.repeat(101), 'has space in it', 'ñandú-12345'])(
    'rejects %j with ORDER_IDEMPOTENCY_KEY_INVALID',
    (key) => {
      try {
        parseOrderIdempotencyKey(key);
        throw new Error('expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'ORDER_IDEMPOTENCY_KEY_INVALID',
        });
      }
    },
  );
});

describe('assertSameOrderPayload', () => {
  const stored = {
    notes: 'Ronda dos.',
    orderItems: [
      {
        menuItemId: 'm2',
        quantity: 1,
        notes: 'Sin cebolla.',
        modifiers: [],
      },
      {
        menuItemId: 'm1',
        quantity: 2,
        notes: null,
        modifiers: [{ modifierOptionId: 'a' }, { modifierOptionId: 'b' }],
      },
    ],
  };

  it('ignores item order, modifier order and surrounding whitespace', () => {
    expect(() =>
      assertSameOrderPayload(stored, {
        notes: '  Ronda dos. ',
        items: [
          { menuItemId: 'm1', quantity: 2, modifierOptionIds: ['b', 'a'] },
          { menuItemId: 'm2', quantity: 1, notes: ' Sin cebolla. ' },
        ],
      }),
    ).not.toThrow();
  });

  it.each([
    [
      'quantity',
      { menuItemId: 'm1', quantity: 3, modifierOptionIds: ['a', 'b'] },
    ],
    ['modifiers', { menuItemId: 'm1', quantity: 2, modifierOptionIds: ['a'] }],
    [
      'notes',
      {
        menuItemId: 'm1',
        quantity: 2,
        notes: 'x',
        modifierOptionIds: ['a', 'b'],
      },
    ],
    [
      'menu item',
      { menuItemId: 'm9', quantity: 2, modifierOptionIds: ['a', 'b'] },
    ],
  ])('rejects a different %s', (_label, changed) => {
    const attempt = () =>
      assertSameOrderPayload(stored, {
        notes: 'Ronda dos.',
        items: [
          { menuItemId: 'm2', quantity: 1, notes: 'Sin cebolla.' },
          changed,
        ],
      });

    expect(attempt).toThrow(ConflictException);
  });

  it('rejects different order notes', () => {
    expect(() =>
      assertSameOrderPayload(stored, {
        items: [
          { menuItemId: 'm2', quantity: 1, notes: 'Sin cebolla.' },
          { menuItemId: 'm1', quantity: 2, modifierOptionIds: ['a', 'b'] },
        ],
      }),
    ).toThrow(ConflictException);
  });
});
