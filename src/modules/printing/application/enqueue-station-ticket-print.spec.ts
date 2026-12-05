import type { Prisma } from '@prisma/client';
import { routeOrderToStations } from '../../orders/application/route-order-to-stations';
import {
  allocateTicketSeq,
  bindTicketCounterClient,
  enqueueStationTicketPrintsAfterCommit,
  enqueueStationTicketPrintsUnsafe,
} from './enqueue-station-ticket-print';
import { printActivity } from '../domain/print-activity';
import { voidStationTicketPrint } from './void-station-ticket-print';

type Fake = Record<string, any>;

function ticketRow(overrides: Fake = {}): Fake {
  return {
    id: 'st-1',
    branchId: 'br-1',
    preparationStationId: 'ps-1',
    status: 'PENDING',
    displayNumber: null,
    sentAt: new Date('2026-11-25T17:32:00.000Z'),
    createdAt: new Date('2026-11-25T17:32:00.000Z'),
    preparationStation: {
      id: 'ps-1',
      branchId: 'br-1',
      name: 'pizza',
      printCode: '01',
    },
    branch: {
      restaurant: { timezone: 'America/Santiago' },
      settings: { businessDayStartHour: 4 },
    },
    order: {
      source: 'WAITER',
      notes: null,
      createdByStaffUser: { firstName: 'Juanita', lastName: 'Cajero' },
      tableSession: {
        isCounter: false,
        ticketNumber: null,
        customerLabel: null,
        table: { code: '7' },
      },
    },
    stationTicketItems: [
      {
        quantity: 1,
        orderItem: { nameSnapshot: 'Pizza', notes: null, modifiers: [] },
      },
    ],
    ...overrides,
  };
}

function makeTx(options: {
  ticket?: Fake | null;
  tickets?: Fake[];
  printers?: Fake[];
  failOn?: string;
}) {
  const counters = new Map<string, number>();
  const calls: string[] = [];
  const created: Fake[] = [];
  const inFlight = { current: 0, max: 0 };
  let lock: Promise<unknown> = Promise.resolve();

  const tx: Fake = {
    $executeRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('');
      calls.push(sql.trim());

      if (options.failOn && sql.includes(options.failOn)) {
        return Promise.reject(new Error('sql boom'));
      }

      return Promise.resolve(1);
    }),
    $queryRaw: jest.fn(
      (_strings: TemplateStringsArray, stationId: string, date: string) => {
        inFlight.current += 1;
        inFlight.max = Math.max(inFlight.max, inFlight.current);
        const run = lock.then(async () => {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.random() * 3),
          );
          const key = `${stationId}:${date}`;
          const next = (counters.get(key) ?? 0) + 1;
          counters.set(key, next);
          inFlight.current -= 1;

          return [{ last_seq: next }];
        });
        lock = run.catch(() => undefined);

        return run;
      },
    ),
    stationTicket: {
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn((args?: { where?: { id?: { in?: string[] } } }) =>
        Promise.resolve(
          args?.where?.id?.in
            ? (options.tickets ?? (options.ticket ? [options.ticket] : []))
            : [{ id: 'st-1', branchId: 'br-1' }],
        ),
      ),
    },
    printerStation: {
      findMany: jest.fn().mockResolvedValue(options.printers ?? []),
    },
    preparationStation: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    printJob: {
      createMany: jest.fn((args: { data: Fake[] }) => {
        created.push(...args.data);

        return Promise.resolve({ count: args.data.length });
      }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    staffUser: { findUnique: jest.fn().mockResolvedValue(null) },
  };

  return {
    tx: tx as unknown as Prisma.TransactionClient,
    fake: tx,
    calls,
    created,
    counters,
    inFlight,
  };
}

const printer = (id: string, copies = 1, stationId = 'ps-1'): Fake => ({
  preparationStationId: stationId,
  printer: { id, copies, active: true },
});

describe('daily numbering', () => {
  afterEach(() => bindTicketCounterClient(null));

  it('allocates on the bound autocommit client, never on the order transaction', async () => {
    const { tx, fake } = makeTx({});
    const root = makeTx({});

    bindTicketCounterClient(root.fake as never);

    expect(await allocateTicketSeq(tx, 'ps-1', '2026-11-25')).toBe(1);
    expect(await allocateTicketSeq(tx, 'ps-1', '2026-11-25')).toBe(2);
    expect(fake.$queryRaw).not.toHaveBeenCalled();
    expect(root.fake.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('keeps numbers unique and strictly increasing when the order transaction rolls back', async () => {
    const { tx } = makeTx({
      ticket: ticketRow(),
      printers: [printer('p-1')],
      failOn: 'never',
    });
    const root = makeTx({});

    bindTicketCounterClient(root.fake as never);
    (tx as never as Fake).printJob.createMany.mockRejectedValueOnce(
      new Error('constraint'),
    );
    await expect(
      enqueueStationTicketPrintsUnsafe(tx, ['st-1']),
    ).rejects.toThrow('constraint');
    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    const numbers = (tx as never as Fake).stationTicket.update.mock.calls.map(
      (c: Fake[]) => c[0].data.displayNumber,
    );

    expect(numbers).toEqual(['#01-001', '#01-002']);
  });

  it('allocates 1..20 without gaps or repeats under concurrency', async () => {
    const { tx } = makeTx({});
    const seqs = await Promise.all(
      Array.from({ length: 20 }, () =>
        allocateTicketSeq(tx, 'ps-1', '2026-11-25'),
      ),
    );

    expect([...seqs].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it('keeps independent counters per station and per business day', async () => {
    const { tx } = makeTx({});

    expect(await allocateTicketSeq(tx, 'ps-1', '2026-11-25')).toBe(1);
    expect(await allocateTicketSeq(tx, 'ps-2', '2026-11-25')).toBe(1);
    expect(await allocateTicketSeq(tx, 'ps-1', '2026-11-26')).toBe(1);
    expect(await allocateTicketSeq(tx, 'ps-1', '2026-11-25')).toBe(2);
  });
});

describe('enqueueStationTicketPrint', () => {
  it('numbers the ticket and creates one job per printer with idempotency keys', async () => {
    const { tx, fake, created } = makeTx({
      ticket: ticketRow(),
      printers: [printer('p-1', 2), printer('p-2')],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(fake.stationTicket.findMany).toHaveBeenCalledTimes(1);
    expect(fake.printerStation.findMany).toHaveBeenCalledTimes(1);
    expect(fake.printJob.createMany).toHaveBeenCalledTimes(1);
    expect(fake.stationTicket.update).toHaveBeenCalledWith({
      where: { id: 'st-1' },
      data: {
        displayNumber: '#01-001',
        businessDate: new Date('2026-11-25T00:00:00.000Z'),
      },
    });
    expect(created.map((j) => j.idempotencyKey)).toEqual([
      'ST:st-1:P:p-1:R0',
      'ST:st-1:P:p-2:R0',
    ]);
    expect(created[0].document.copies).toBe(2);
    expect(created[0].document.header.number).toBe('#01-001');
    expect(fake.printJob.createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });

  it('freezes allergens and the allergy banner into the document', async () => {
    const { tx, fake, created } = makeTx({
      ticket: ticketRow({
        order: {
          ...ticketRow().order,
          notes: 'Alergia al maní',
        },
        stationTicketItems: [
          {
            quantity: 1,
            orderItem: {
              nameSnapshot: 'Pizza',
              notes: null,
              modifiers: [],
              menuItem: { dietaryTags: ['GLUTEN', 'VEGAN', 'LACTOSE'] },
            },
          },
          {
            quantity: 1,
            orderItem: {
              nameSnapshot: 'Agua',
              notes: null,
              modifiers: [],
              menuItem: null,
            },
          },
        ],
      }),
      printers: [printer('p-1')],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    const args = fake.stationTicket.findMany.mock.calls[0][0];

    expect(args.relationLoadStrategy).toBe('join');
    expect(
      args.include.stationTicketItems.include.orderItem.include.menuItem,
    ).toEqual({ select: { dietaryTags: true } });
    expect(created[0].document.banners).toEqual(['** ALERGIA **']);
    expect(created[0].document.lines[0].allergens).toEqual([
      'gluten',
      'lactosa',
    ]);
    expect('allergens' in created[0].document.lines[1]).toBe(false);
  });

  it('adds the allergy banner from a line note only and omits it otherwise', async () => {
    const lineNote = makeTx({
      ticket: ticketRow({
        stationTicketItems: [
          {
            quantity: 1,
            orderItem: {
              nameSnapshot: 'Pizza',
              notes: 'tengo celiaquía',
              modifiers: [],
            },
          },
        ],
      }),
      printers: [printer('p-1')],
    });
    const plain = makeTx({
      ticket: ticketRow(),
      printers: [printer('p-1')],
    });

    await enqueueStationTicketPrintsUnsafe(lineNote.tx, ['st-1']);
    await enqueueStationTicketPrintsUnsafe(plain.tx, ['st-1']);

    expect(lineNote.created[0].document.banners).toEqual(['** ALERGIA **']);
    expect(plain.created[0].document.banners).toEqual([]);
    expect('allergens' in plain.created[0].document.lines[0]).toBe(false);
  });

  it('assigns the next print code when the station has printers but no code', async () => {
    const { tx, fake } = makeTx({
      ticket: ticketRow({
        preparationStation: {
          id: 'ps-1',
          branchId: 'br-1',
          name: 'pizza',
          printCode: null,
        },
      }),
      printers: [printer('p-1')],
    });

    fake.preparationStation.findMany.mockResolvedValue([
      { printCode: '01' },
      { printCode: '07' },
    ]);
    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(fake.preparationStation.update).toHaveBeenCalledWith({
      where: { id: 'ps-1' },
      data: { printCode: '08' },
    });
    expect(fake.stationTicket.update.mock.calls[0][0].data.displayNumber).toBe(
      '#08-001',
    );
  });

  it('serializes code assignment per branch and reuses a code assigned meanwhile', async () => {
    const { tx, fake, calls } = makeTx({
      ticket: ticketRow({
        preparationStation: {
          id: 'ps-1',
          branchId: 'br-1',
          name: 'pizza',
          printCode: null,
        },
      }),
      printers: [printer('p-1')],
    });

    fake.preparationStation.findMany.mockResolvedValue([
      { id: 'ps-1', printCode: '03' },
      { id: 'ps-2', printCode: '04' },
    ]);
    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(calls.some((c) => c.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(fake.preparationStation.update).not.toHaveBeenCalled();
    expect(fake.stationTicket.update.mock.calls[0][0].data.displayNumber).toBe(
      '#03-001',
    );
  });

  it('does nothing when there is no print code and no printers', async () => {
    const { tx, fake, created } = makeTx({
      ticket: ticketRow({
        preparationStation: {
          id: 'ps-1',
          branchId: 'br-1',
          name: 'pizza',
          printCode: null,
        },
      }),
      printers: [],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(fake.stationTicket.update).not.toHaveBeenCalled();
    expect(fake.$queryRaw).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('numbers the ticket even without printers when the station has a code', async () => {
    const { tx, fake, created } = makeTx({
      ticket: ticketRow(),
      printers: [],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(fake.stationTicket.update).toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('numbers several tickets in order, one counter query at a time on the transaction', async () => {
    const { tx, fake, inFlight } = makeTx({
      tickets: [
        ticketRow({ id: 'st-1' }),
        ticketRow({ id: 'st-2' }),
        ticketRow({ id: 'st-3' }),
      ],
      printers: [printer('p-1')],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1', 'st-2', 'st-3']);

    expect(inFlight.max).toBe(1);
    expect(
      fake.stationTicket.update.mock.calls.map(
        (
          call: [{ where: { id: string }; data: { displayNumber: string } }],
        ) => [call[0].where.id, call[0].data.displayNumber],
      ),
    ).toEqual([
      ['st-1', '#01-001'],
      ['st-2', '#01-002'],
      ['st-3', '#01-003'],
    ]);
  });

  it('does not renumber a ticket that already has a number', async () => {
    const { tx, fake, created } = makeTx({
      ticket: ticketRow({ displayNumber: '#01-005' }),
      printers: [printer('p-1')],
    });

    await enqueueStationTicketPrintsUnsafe(tx, ['st-1']);

    expect(fake.$queryRaw).not.toHaveBeenCalled();
    expect(created[0].document.header.number).toBe('#01-005');
  });
});

describe('routeOrderToStations', () => {
  const items = [
    { orderItemId: 'oi-1', preparationStationId: 'ps-1', quantity: 1 },
    { orderItemId: 'oi-2', preparationStationId: 'ps-2', quantity: 2 },
    { orderItemId: 'oi-3', preparationStationId: 'ps-1', quantity: 3 },
  ];

  it('inserts one ticket per station and all their items in two statements without enqueueing prints', async () => {
    const ticketCreateMany = jest.fn().mockResolvedValue({ count: 2 });
    const itemCreateMany = jest.fn().mockResolvedValue({ count: 3 });
    const tx = {
      stationTicket: { createMany: ticketCreateMany },
      stationTicketItem: { createMany: itemCreateMany },
      $executeRaw: jest.fn(),
    } as unknown as Prisma.TransactionClient;

    const ids = await routeOrderToStations(
      tx,
      { id: 'o-1', branchId: 'br-1' },
      items,
    );

    expect(ticketCreateMany).toHaveBeenCalledTimes(1);
    expect(itemCreateMany).toHaveBeenCalledTimes(1);
    expect((tx as never as Fake).$executeRaw).not.toHaveBeenCalled();

    const tickets = ticketCreateMany.mock.calls[0][0].data as Fake[];
    const rows = itemCreateMany.mock.calls[0][0].data as Fake[];

    expect(ids).toEqual(tickets.map((t) => t.id));
    expect(tickets.map((t) => t.preparationStationId)).toEqual([
      'ps-1',
      'ps-2',
    ]);
    expect(rows.map((r) => [r.stationTicketId, r.orderItemId])).toEqual([
      [ids[0], 'oi-1'],
      [ids[0], 'oi-3'],
      [ids[1], 'oi-2'],
    ]);
    const times = rows.map((r) => r.createdAt.getTime());

    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(new Set(times).size).toBe(times.length);
  });
});

describe('enqueueStationTicketPrintsAfterCommit', () => {
  it('runs the enqueue inside its own transaction', async () => {
    const built = makeTx({ ticket: ticketRow(), printers: [printer('p-1')] });
    const client = {
      $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) =>
        cb(built.tx),
      ),
    };

    await enqueueStationTicketPrintsAfterCommit(client as never, ['st-1']);

    expect(client.$transaction).toHaveBeenCalledTimes(1);
    expect(built.created.map((j) => j.idempotencyKey)).toEqual([
      'ST:st-1:P:p-1:R0',
    ]);
    expect(built.calls.some((c) => c.includes('SAVEPOINT'))).toBe(false);
  });

  it('does not open a transaction without tickets', async () => {
    const client = { $transaction: jest.fn() };

    await enqueueStationTicketPrintsAfterCommit(client as never, []);

    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it('swallows failures so the order response is not affected', async () => {
    const client = {
      $transaction: jest.fn().mockRejectedValue(new Error('boom')),
    };

    await expect(
      enqueueStationTicketPrintsAfterCommit(client as never, ['st-1']),
    ).resolves.toBeUndefined();
  });

  describe('print activity signal', () => {
    const seen = jest.fn();
    let off: () => void;

    beforeEach(() => {
      seen.mockClear();
      off = printActivity.on(seen);
    });

    afterEach(() => {
      off();
    });

    it('emits one kick after the transaction succeeds', async () => {
      const built = makeTx({ ticket: ticketRow(), printers: [printer('p-1')] });
      const client = {
        $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) =>
          cb(built.tx),
        ),
      };

      await enqueueStationTicketPrintsAfterCommit(client as never, ['st-1']);

      expect(seen.mock.calls).toEqual([['kick']]);
    });

    it('emits nothing when the transaction fails or there are no tickets', async () => {
      const client = {
        $transaction: jest.fn().mockRejectedValue(new Error('boom')),
      };

      await enqueueStationTicketPrintsAfterCommit(client as never, ['st-1']);
      await enqueueStationTicketPrintsAfterCommit(client as never, []);

      expect(seen).not.toHaveBeenCalled();
    });
  });
});

describe('voidStationTicketPrint', () => {
  const docOf = () => ({
    v: 1,
    kind: 'COMANDA',
    copies: 1,
    header: { station: 'pizza', number: '#01-001' },
    meta: {
      printedAtLabel: '25/11/2026 14:32',
      createdAtIso: '2026-11-25T17:32:00.000Z',
      placeLabel: 'MESA 7',
      staffLabel: 'CAJERO, JUANITA',
      customerLabel: null,
      orderNotes: null,
    },
    banners: [],
    lines: [],
    footer: { qrPayload: null },
  });
  const job = (id: string, status: string, printVoidSlips = true): Fake => ({
    id,
    status,
    branchId: 'br-1',
    printerId: `p-${id}`,
    stationTicketId: 'st-1',
    document: docOf(),
    printer: { printVoidSlips, active: true },
    branch: { restaurant: { timezone: 'America/Santiago' } },
  });

  it('cancels pending and failed jobs and slips only printed or claimed ones', async () => {
    const { tx, fake, created } = makeTx({});

    fake.printJob.findMany.mockResolvedValue([
      job('a', 'PENDING'),
      job('b', 'FAILED'),
      job('c', 'PRINTED'),
      job('d', 'CLAIMED'),
      job('e', 'PRINTED', false),
    ]);
    fake.staffUser.findUnique.mockResolvedValue({
      firstName: 'Ana',
      lastName: 'Perez',
    });

    await voidStationTicketPrint(
      tx,
      { stationTicketId: 'st-1' },
      { reason: 'Error de mesero', actorStaffUserId: 'su-1' },
    );

    expect(fake.printJob.updateMany.mock.calls[0][0].where.id.in).toEqual([
      'a',
      'b',
    ]);
    expect(created.map((j) => j.idempotencyKey)).toEqual([
      'ST:st-1:P:p-c:VOID',
      'ST:st-1:P:p-d:VOID',
    ]);
    expect(created[0].kind).toBe('VOID');
    expect(created[0].document.banners).toContain('Motivo: Error de mesero');
    expect(created[0].document.banners).toContain('Anulado por: PEREZ, ANA');
  });

  describe('print activity signal', () => {
    const seen = jest.fn();
    let off: () => void;

    beforeEach(() => {
      seen.mockClear();
      off = printActivity.on(seen);
    });

    afterEach(() => {
      off();
    });

    it('emits hold and not kick when void slips are queued', async () => {
      const { tx, fake } = makeTx({});

      fake.printJob.findMany.mockResolvedValue([job('c', 'PRINTED')]);

      await voidStationTicketPrint(
        tx,
        { stationTicketId: 'st-1' },
        { reason: null, actorStaffUserId: null },
      );

      expect(seen.mock.calls).toEqual([['hold']]);
    });

    it('emits nothing when only pending jobs are cancelled or there are no jobs', async () => {
      const onlyPending = makeTx({});

      onlyPending.fake.printJob.findMany.mockResolvedValue([
        job('a', 'PENDING'),
      ]);

      await voidStationTicketPrint(
        onlyPending.tx,
        { stationTicketId: 'st-1' },
        { reason: null, actorStaffUserId: null },
      );
      await voidStationTicketPrint(
        makeTx({}).tx,
        { stationTicketId: 'st-1' },
        { reason: null, actorStaffUserId: null },
      );

      expect(seen).not.toHaveBeenCalled();
    });
  });

  it('reads the comanda jobs of all the cancelled orders in one query and opens no savepoint when there is none', async () => {
    const { tx, fake, calls } = makeTx({});

    await voidStationTicketPrint(
      tx,
      { orderIds: ['o-1', 'o-2', 'o-3'] },
      { reason: null, actorStaffUserId: null },
    );

    expect(fake.printJob.findMany).toHaveBeenCalledTimes(1);
    expect(fake.printJob.findMany.mock.calls[0][0].where).toEqual({
      kind: 'COMANDA',
      reprintOfId: null,
      stationTicket: {
        is: {
          orderId: { in: ['o-1', 'o-2', 'o-3'] },
          status: { not: 'CANCELLED' },
        },
      },
    });
    expect(fake.stationTicket.findMany).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('wraps only the writes in a savepoint and slips the jobs of every order together', async () => {
    const { tx, fake, calls, created } = makeTx({});

    fake.printJob.findMany.mockResolvedValue([
      { ...job('a', 'PENDING'), stationTicketId: 'st-1' },
      { ...job('b', 'PRINTED'), stationTicketId: 'st-2' },
      { ...job('c', 'CLAIMED'), stationTicketId: 'st-3' },
    ]);

    await voidStationTicketPrint(
      tx,
      { orderIds: ['o-1', 'o-2', 'o-3'] },
      { reason: null, actorStaffUserId: null },
    );

    expect(fake.printJob.updateMany).toHaveBeenCalledTimes(1);
    expect(created.map((j) => j.idempotencyKey)).toEqual([
      'ST:st-2:P:p-b:VOID',
      'ST:st-3:P:p-c:VOID',
    ]);
    expect(calls).toEqual([
      'SAVEPOINT print_hook',
      'RELEASE SAVEPOINT print_hook',
    ]);
  });

  it('opens no savepoint when the only jobs are printed ones on printers without void slips', async () => {
    const { tx, fake, calls } = makeTx({});

    fake.printJob.findMany.mockResolvedValue([job('a', 'PRINTED', false)]);

    await voidStationTicketPrint(
      tx,
      { orderId: 'o-1' },
      { reason: null, actorStaffUserId: null },
    );

    expect(calls).toEqual([]);
    expect(fake.printJob.updateMany).not.toHaveBeenCalled();
  });

  it('does nothing and never throws when there are no jobs or the tx is incomplete', async () => {
    const empty = makeTx({});

    await voidStationTicketPrint(
      empty.tx,
      { orderId: 'o-1' },
      { reason: null, actorStaffUserId: null },
    );
    expect(empty.created).toHaveLength(0);

    const bare = {} as unknown as Prisma.TransactionClient;

    await expect(
      voidStationTicketPrint(
        bare,
        { orderId: 'o-1' },
        { reason: null, actorStaffUserId: null },
      ),
    ).resolves.toBeUndefined();
  });
});
