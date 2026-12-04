import { OrderStatus as S, Prisma } from '@prisma/client';
import {
  COUNTER_FOOD_PENDING_READINESS,
  classifyCounterSection,
  rollupCounterReadiness,
  type CounterReadiness,
} from './counter-readiness';

describe('rollupCounterReadiness', () => {
  it.each([
    [[], 'EMPTY'],
    [[S.CANCELLED], 'EMPTY'],
    [[S.DELIVERED, S.CANCELLED], 'DELIVERED'],
    [[S.READY, S.DELIVERED], 'READY'],
    [[S.READY, S.READY], 'READY'],
    [[S.READY, S.IN_PREPARATION], 'PARTIALLY_READY'],
    [[S.PARTIALLY_READY], 'PARTIALLY_READY'],
    [[S.DELIVERED, S.IN_PREPARATION], 'PREPARING'],
    [[S.IN_PREPARATION, S.ROUTED], 'PREPARING'],
    [[S.CONFIRMED, S.ROUTED], 'WAITING'],
    [[S.READY, S.CANCELLED], 'READY'],
  ] as [S[], string][])('%j -> %s', (statuses, expected) => {
    expect(rollupCounterReadiness(statuses)).toBe(expected);
  });
});

describe('classifyCounterSection', () => {
  const zero = new Prisma.Decimal(0);
  const owed = new Prisma.Decimal(1500);

  it.each([
    ['READY', zero, 'ready'],
    ['READY', owed, 'ready'],
    ['DELIVERED', zero, 'done'],
    ['DELIVERED', owed, 'active'],
    ['EMPTY', zero, 'active'],
    ['EMPTY', owed, 'active'],
    ['WAITING', zero, 'active'],
    ['PREPARING', owed, 'active'],
    ['PARTIALLY_READY', zero, 'active'],
  ] as [CounterReadiness, Prisma.Decimal, string][])(
    '%s with remaining %s -> %s',
    (readiness, remaining, expected) => {
      expect(classifyCounterSection(readiness, remaining)).toBe(expected);
    },
  );

  it('treats a negative remaining of a delivered table as done', () => {
    expect(classifyCounterSection('DELIVERED', new Prisma.Decimal(-1))).toBe(
      'done',
    );
  });
});

describe('COUNTER_FOOD_PENDING_READINESS', () => {
  it('lists the states with food still in the kitchen path', () => {
    expect(COUNTER_FOOD_PENDING_READINESS).toEqual([
      'WAITING',
      'PREPARING',
      'PARTIALLY_READY',
      'READY',
    ]);
  });
});
