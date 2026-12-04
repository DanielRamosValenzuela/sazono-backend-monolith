import type { Prisma } from '@prisma/client';
import { retargetStationTicketPrints } from './retarget-station-ticket-print';

type Fake = Record<string, unknown>;

const NOW = new Date('2026-12-04T20:00:00.000Z');

const document = (number: string): Fake => ({
  v: 1,
  kind: 'COMANDA',
  copies: 2,
  header: { station: 'pizza', number },
  meta: {
    printedAtLabel: '04/12/2026 17:00',
    createdAtIso: '2026-12-04T19:00:00.000Z',
    placeLabel: 'MESA 4',
    staffLabel: 'CAJERO, JUANITA',
    customerLabel: 'Pedro',
    orderNotes: 'sin sal',
  },
  banners: [],
  lines: [{ qty: 1, name: 'Pizza', options: [], note: 'sin oregano' }],
  footer: { qrPayload: null },
});

const printedJob = (id: string, printerId: string, number: string): Fake => ({
  id,
  branchId: 'br-1',
  printerId,
  stationTicketId: `st-${id}`,
  document: document(number),
  branch: { restaurant: { timezone: 'America/Santiago' } },
});

function makeTx(printed: Fake[] = [], options: { failUpdate?: boolean } = {}) {
  const statements: { sql: string; values: unknown[] }[] = [];
  const printJob = {
    findMany: jest.fn().mockResolvedValue(printed),
    createMany: jest.fn().mockResolvedValue({ count: printed.length }),
  };
  const executeRaw = jest.fn(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();

      statements.push({ sql, values });

      if (options.failUpdate && sql.startsWith('UPDATE print_jobs')) {
        return Promise.reject(new Error('sql boom'));
      }

      return Promise.resolve(1);
    },
  );
  const tx = {
    $executeRaw: executeRaw,
    printJob,
    staffUser: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ firstName: 'Ana', lastName: 'Pérez' }),
    },
  };

  return {
    tx: tx as unknown as Prisma.TransactionClient,
    executeRaw,
    printJob,
    statements,
  };
}

const input = {
  orderIds: ['order-1', 'order-2'],
  fromLabel: 'MESA 4',
  toLabel: 'MESA 7',
  actorStaffUserId: 'staff-1',
};

describe('retargetStationTicketPrints', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('does not query anything without orders', async () => {
    const { tx, printJob, executeRaw } = makeTx();

    await retargetStationTicketPrints(tx, { ...input, orderIds: [] });

    expect(executeRaw).not.toHaveBeenCalled();
    expect(printJob.findMany).not.toHaveBeenCalled();
  });

  it('patches only pending and failed comandas and never the notices', async () => {
    const { tx, statements } = makeTx();

    await retargetStationTicketPrints(tx, input);

    const update = statements.find((s) =>
      s.sql.startsWith('UPDATE print_jobs'),
    );

    expect(update).toBeDefined();
    expect(update?.sql).toContain("'{meta,placeLabel}'");
    expect(update?.sql).toContain("pj.status::text IN ('PENDING', 'FAILED')");
    expect(update?.sql).toContain("pj.kind::text = 'COMANDA'");
    expect(update?.sql).toContain("pj.idempotency_key !~ ':MV[0-9]+$'");
    expect(update?.values).toEqual(['MESA 7', ['order-1', 'order-2']]);
    expect(statements.map((s) => s.sql)).toEqual([
      'SAVEPOINT print_hook',
      expect.stringContaining('UPDATE print_jobs'),
      'RELEASE SAVEPOINT print_hook',
    ]);
  });

  it('looks only for printed originals of live tickets on active printers with notices enabled', async () => {
    const { tx, printJob } = makeTx();

    await retargetStationTicketPrints(tx, input);

    expect(printJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          kind: 'COMANDA',
          reprintOfId: null,
          status: { in: ['PRINTED', 'CLAIMED'] },
          stationTicket: {
            is: {
              orderId: { in: input.orderIds },
              status: { in: ['PENDING', 'IN_PROGRESS'] },
            },
          },
          printer: { is: { active: true, printVoidSlips: true } },
        },
      }),
    );
    expect(printJob.createMany).not.toHaveBeenCalled();
  });

  it('creates one notice per printer, not per ticket', async () => {
    const { tx, printJob } = makeTx([
      printedJob('a', 'pr-1', '#01-023'),
      printedJob('b', 'pr-1', '#01-024'),
      printedJob('c', 'pr-2', '#02-005'),
    ]);

    await retargetStationTicketPrints(tx, input);

    const { data, skipDuplicates } = printJob.createMany.mock.calls[0][0];

    expect(skipDuplicates).toBe(true);
    expect(data).toHaveLength(2);

    const [first, second] = data;

    expect(first).toMatchObject({
      branchId: 'br-1',
      printerId: 'pr-1',
      stationTicketId: 'st-a',
      kind: 'COMANDA',
      reprintOfId: 'a',
      idempotencyKey: `ST:st-a:P:pr-1:MV${NOW.getTime()}`,
    });
    expect(first.document.lines).toEqual([]);
    expect(first.document.copies).toBe(1);
    expect(first.document.meta.placeLabel).toBe('MESA 7');
    expect(first.document.meta.orderNotes).toBeNull();
    expect(first.document.meta.customerLabel).toBeNull();
    expect(first.document.banners).toEqual([
      'CAMBIO DE MESA',
      'MESA 4 -> MESA 7',
      'Comanda #01-023, #01-024',
      'Cambiado por: PÉREZ, ANA',
    ]);
    expect(second).toMatchObject({
      printerId: 'pr-2',
      reprintOfId: 'c',
      idempotencyKey: `ST:st-c:P:pr-2:MV${NOW.getTime()}`,
    });
  });

  it('skips jobs without a ticket or with an invalid document', async () => {
    const { tx, printJob } = makeTx([
      { ...printedJob('a', 'pr-1', '#01-023'), stationTicketId: null },
      { ...printedJob('b', 'pr-1', '#01-024'), document: { nope: true } },
    ]);

    await retargetStationTicketPrints(tx, input);

    expect(printJob.createMany).not.toHaveBeenCalled();
  });

  it('swallows an internal failure, rolls back the savepoint and keeps the operation alive', async () => {
    const { tx, printJob, statements } = makeTx([], { failUpdate: true });

    await expect(
      retargetStationTicketPrints(tx, input),
    ).resolves.toBeUndefined();

    expect(printJob.findMany).not.toHaveBeenCalled();
    expect(statements.map((s) => s.sql)).toEqual([
      'SAVEPOINT print_hook',
      expect.stringContaining('UPDATE print_jobs'),
      'ROLLBACK TO SAVEPOINT print_hook',
      'RELEASE SAVEPOINT print_hook',
    ]);
  });
});
