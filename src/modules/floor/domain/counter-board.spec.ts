import {
  buildCounterBoard,
  normalizeCounterSearch,
  type CounterBoardSourceItem,
} from './counter-board';
import type { CounterReadiness } from './counter-readiness';

function item(
  ticketNumber: number,
  readiness: CounterReadiness,
  remaining: string,
  extra: Partial<CounterBoardSourceItem> = {},
): CounterBoardSourceItem {
  return {
    tableSessionId: `id-${String(ticketNumber).padStart(3, '0')}`,
    ticketNumber,
    customerLabel: null,
    openedAt: new Date(Date.UTC(2026, 7, 1, 10, ticketNumber)).toISOString(),
    readiness,
    bill: { remaining },
    ...extra,
  };
}

function twelve(): CounterBoardSourceItem[] {
  return [
    item(1, 'READY', '4500'),
    item(2, 'READY', '0', { customerLabel: 'Ana M.' }),
    item(3, 'READY', '2000'),
    item(4, 'EMPTY', '0'),
    item(5, 'WAITING', '3000'),
    item(6, 'PREPARING', '9000'),
    item(7, 'DELIVERED', '1500'),
    item(8, 'PARTIALLY_READY', '1200'),
    item(9, 'DELIVERED', '0'),
    item(10, 'DELIVERED', '0'),
    item(11, 'DELIVERED', '0'),
    item(12, 'DELIVERED', '0'),
  ];
}

describe('normalizeCounterSearch', () => {
  it.each([
    [undefined, ''],
    ['', ''],
    ['   ', ''],
    ['#', ''],
    ['  #A ', 'a'],
    ['#27', '27'],
    ['Ana M.', 'ana m.'],
  ])('%j -> %j', (raw, expected) => {
    expect(normalizeCounterSearch(raw)).toBe(expected);
  });
});

describe('buildCounterBoard', () => {
  it('classifies into ready, active and done with complete counts', () => {
    const board = buildCounterBoard(twelve());

    expect(board.totalOpen).toBe(12);
    expect(board.counts).toEqual({ total: 12, ready: 3, active: 5, done: 4 });
    expect(board.sections.ready.map((i) => i.ticketNumber)).toEqual([1, 2, 3]);
    expect(board.sections.active.map((i) => i.ticketNumber)).toEqual([
      4, 5, 6, 7, 8,
    ]);
    expect(board.sections.done.map((i) => i.ticketNumber)).toEqual([
      12, 11, 10, 9,
    ]);
  });

  it('keeps total equal to ready + active + done', () => {
    const { counts } = buildCounterBoard(twelve(), { q: '1' });
    expect(counts.total).toBe(counts.ready + counts.active + counts.done);
  });

  it('applies limit per section and doneLimit to done only', () => {
    const board = buildCounterBoard(twelve(), { limit: 2, doneLimit: 1 });

    expect(board.sections.ready).toHaveLength(2);
    expect(board.sections.active).toHaveLength(2);
    expect(board.sections.done).toHaveLength(1);
    expect(board.counts).toEqual({ total: 12, ready: 3, active: 5, done: 4 });
  });

  it('defaults to 50 and 10', () => {
    const many = Array.from({ length: 80 }, (_, index) =>
      item(
        index + 1,
        index < 60 ? 'WAITING' : 'DELIVERED',
        index < 60 ? '1' : '0',
      ),
    );
    const board = buildCounterBoard(many);

    expect(board.sections.active).toHaveLength(50);
    expect(board.sections.done).toHaveLength(10);
    expect(board.counts.active).toBe(60);
    expect(board.counts.done).toBe(20);
  });

  it('doneLimit 0 empties done but keeps its count', () => {
    const board = buildCounterBoard(twelve(), { doneLimit: 0 });
    expect(board.sections.done).toEqual([]);
    expect(board.counts.done).toBe(4);
  });

  it('returns only the requested section with complete counts', () => {
    const board = buildCounterBoard(twelve(), {
      section: 'done',
      doneLimit: 3,
    });

    expect(board.sections.ready).toEqual([]);
    expect(board.sections.active).toEqual([]);
    expect(board.sections.done.map((i) => i.ticketNumber)).toEqual([
      12, 11, 10,
    ]);
    expect(board.counts).toEqual({ total: 12, ready: 3, active: 5, done: 4 });
  });

  it('orders ready and active ascending and done descending with an id tiebreak', () => {
    const same = new Date(Date.UTC(2026, 7, 1, 9, 0)).toISOString();
    const items = [
      item(1, 'WAITING', '1', { tableSessionId: 'b', openedAt: same }),
      item(2, 'WAITING', '1', { tableSessionId: 'a', openedAt: same }),
      item(3, 'DELIVERED', '0', { tableSessionId: 'c', openedAt: same }),
      item(4, 'DELIVERED', '0', { tableSessionId: 'd', openedAt: same }),
    ];

    const first = buildCounterBoard(items);
    const second = buildCounterBoard([...items].reverse());

    expect(first.sections.active.map((i) => i.tableSessionId)).toEqual([
      'a',
      'b',
    ]);
    expect(first.sections.done.map((i) => i.tableSessionId)).toEqual([
      'd',
      'c',
    ]);
    expect(second).toEqual(first);
  });

  it('searches by number substring, hash prefix and label', () => {
    const items = [
      ...twelve(),
      item(21, 'WAITING', '1'),
      item(27, 'WAITING', '1', { customerLabel: 'Mesa 27 de mayo' }),
      item(30, 'WAITING', '1', { customerLabel: '27 de mayo' }),
    ];

    const tickets = (q: string) => {
      const { sections } = buildCounterBoard(items, {
        q,
        limit: 200,
        doneLimit: 200,
      });

      return [...sections.ready, ...sections.active, ...sections.done]
        .map((i) => i.ticketNumber)
        .sort((x, y) => Number(x) - Number(y));
    };

    expect(tickets('#27')).toEqual([27, 30]);
    expect(tickets('2')).toEqual([2, 12, 21, 27, 30]);
    expect(tickets('ana')).toEqual([2]);
    expect(tickets('27')).toEqual([27, 30]);
  });

  it('keeps totalOpen and foodPending when the search matches nothing', () => {
    const board = buildCounterBoard(twelve(), { q: 'zzzz' });

    expect(board.counts).toEqual({ total: 0, ready: 0, active: 0, done: 0 });
    expect(board.totalOpen).toBe(12);
    expect(board.foodPending).toBe(6);
  });

  it('counts food pending only for WAITING, PREPARING, PARTIALLY_READY and READY', () => {
    const board = buildCounterBoard([
      item(1, 'EMPTY', '1000'),
      item(2, 'DELIVERED', '1000'),
      item(3, 'WAITING', '0'),
      item(4, 'PREPARING', '0'),
      item(5, 'PARTIALLY_READY', '0'),
      item(6, 'READY', '0'),
    ]);

    expect(board.foodPending).toBe(4);
  });

  it('treats a blank or hash-only search as empty', () => {
    expect(buildCounterBoard(twelve(), { q: '  ' }).counts.total).toBe(12);
    expect(buildCounterBoard(twelve(), { q: '#' }).counts.total).toBe(12);
  });

  it('is deterministic and carries no time field', () => {
    const a = JSON.stringify(buildCounterBoard(twelve()));
    const b = JSON.stringify(buildCounterBoard(twelve()));

    expect(a).toBe(b);
    expect(Object.keys(JSON.parse(a) as object)).toEqual([
      'totalOpen',
      'foodPending',
      'counts',
      'sections',
    ]);
  });
});
