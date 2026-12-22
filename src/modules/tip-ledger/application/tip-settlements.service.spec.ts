import { Prisma } from '@prisma/client';
import { groupLedger, type LedgerRow } from './tip-ledger-rows';
import { TipSettlementsService } from './tip-settlements.service';

const d = (value: number) => new Prisma.Decimal(value);

const row = (
  id: string,
  staffUserId: string | null,
  agreementId: string | null,
): LedgerRow => ({
  id,
  staffUserId,
  agreementId,
  method: 'CASH',
  paidAt: new Date('2026-12-01T15:00:00.000Z'),
  amount: d(10000),
  tipAmount: d(900),
  refundedTipAmount: d(0),
  pending: d(900),
});

describe('groupLedger', () => {
  it('keeps pooled money with its own agreement', () => {
    const rows = [
      row('p1', 'ana', 'v1'),
      row('p2', null, null),
      row('p3', 'beto', null),
    ];
    const withActive = groupLedger(rows, 'v2');

    expect([...withActive.pools.keys()]).toEqual(['v1', 'v2']);
    expect(withActive.pools.get('v2')?.map((item) => item.id)).toEqual(['p2']);
    expect([...withActive.own.keys()]).toEqual(['beto']);
    expect(groupLedger(rows, null).unassigned.map((item) => item.id)).toEqual([
      'p2',
    ]);
  });
});

describe('TipSettlementsService pool settlement', () => {
  const run = async (
    input: { participantIds: string[]; note?: string },
    status = 'ENDED',
  ) => {
    const tx = {
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn().mockResolvedValue([row('p1', 'ana', 'v1')]),
      tipAgreement: {
        findFirst: jest.fn().mockResolvedValue({
          status,
          splitMethod: 'EQUAL',
          members: ['ana', 'beto', 'caro'].map((staffUserId) => ({
            staffUserId,
            percent: null,
          })),
        }),
      },
      tipSettlement: {
        create: jest.fn().mockResolvedValue({
          id: 's1',
          total: d(900),
          createdAt: new Date(),
          lines: [],
          _count: { payments: 1 },
        }),
      },
    };
    const context = {
      access: jest.fn().mockResolvedValue({ staffUserId: 'boss' }),
      audit: jest.fn(),
    };
    const service = new TipSettlementsService(
      {
        $transaction: (work: (client: unknown) => unknown) => work(tx),
      } as never,
      context as never,
      {} as never,
    );

    await service.settle(
      {} as never,
      'branch',
      {
        kind: 'POOL',
        agreementId: 'v1',
        method: 'TRANSFER',
        paidUpTo: '2026-12-02T00:00:00.000Z',
        expectedAmount: '900',
        ...input,
      },
      { ip: null, userAgent: null },
    );

    const [[{ data }]] = tx.tipSettlement.create.mock.calls as unknown as [
      [
        {
          data: {
            agreementId: string;
            lines: { createMany: { data: Array<{ amount: Prisma.Decimal }> } };
          };
        },
      ],
    ];
    const [[query]] = tx.$queryRaw.mock.calls as unknown as [[Prisma.Sql]];

    return {
      data,
      query,
      amounts: data.lines.createMany.data.map((line) => line.amount.toString()),
    };
  };

  it('splits an ended version among its own members, without unassigned money', async () => {
    const result = await run({ participantIds: ['ana', 'beto', 'caro'] });

    expect(result.data.agreementId).toBe('v1');
    expect(result.amounts).toEqual(['300', '300', '300']);
    expect(result.query.values).toContain('v1');
    expect(result.query.sql).not.toContain('p.tip_staff_user_id IS NULL');
  });

  it('adds never assigned money only to the active version', async () => {
    const result = await run(
      { participantIds: ['ana', 'beto', 'caro'] },
      'ACTIVE',
    );

    expect(result.query.sql).toContain('p.tip_staff_user_id IS NULL');
  });

  it('needs a note to leave a member out and records them with nothing', async () => {
    await expect(run({ participantIds: ['beto'] })).rejects.toMatchObject({
      response: { code: 'TIP_NOTE_REQUIRED' },
    });

    const result = await run({
      participantIds: ['beto'],
      note: 'Ana y Caro no trabajaron',
    });

    expect(result.amounts).toEqual(['0', '900', '0']);
  });

  it('never settles a version that is still pending', async () => {
    await expect(
      run({ participantIds: ['ana'], note: 'nota' }, 'PENDING'),
    ).rejects.toMatchObject({
      response: { code: 'TIP_AGREEMENT_NOT_ACTIVE' },
    });
  });
});
