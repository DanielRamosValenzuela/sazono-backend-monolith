import { HttpException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  BillStatus,
  Prisma,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import type { CreateDinerBillSplitDto } from '../presentation/http/dto/diner-split.dto';
import { CreateDinerBillSplitService } from './create-diner-bill-split.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockAndReadBill: jest.fn(),
}));

const d = (value: number | string) => new Prisma.Decimal(value);
const META = { ip: '203.0.113.7', userAgent: 'jest' };
const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';

type StoredSplit = {
  id: string;
  status: BillSplitStatus;
  splitMode: BillSplitMode;
  createdBySource: string;
  idempotencyKey: string | null;
  participants: Array<{
    id: string;
    participantToken: string;
    displayName: string | null;
    allocatedAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    status: BillSplitParticipantStatus;
    items: Array<{
      billItemId: string;
      quantity: number;
      amount: Prisma.Decimal;
      billItem: { description: string };
    }>;
  }>;
};

type LineRow = {
  id: string;
  quantity: number;
  totalPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  splitClaims: Array<{ quantity: number; amount: Prisma.Decimal }>;
};

const line = (overrides: Partial<LineRow> & { id: string }): LineRow => ({
  quantity: 2,
  totalPrice: d(18000),
  discountAmount: d(0),
  splitClaims: [],
  ...overrides,
});

const storedSplit = (overrides: Partial<StoredSplit> = {}): StoredSplit => ({
  id: 'split-old',
  status: BillSplitStatus.OPEN,
  splitMode: BillSplitMode.BY_AMOUNT,
  createdBySource: 'DINER',
  idempotencyKey: null,
  participants: [
    {
      id: 'old-p0',
      participantToken: 'old-token-0',
      displayName: null,
      allocatedAmount: d(5000),
      paidAmount: d(0),
      status: BillSplitParticipantStatus.PENDING,
      items: [],
    },
    {
      id: 'old-p1',
      participantToken: 'old-token-1',
      displayName: null,
      allocatedAmount: d(5000),
      paidAmount: d(0),
      status: BillSplitParticipantStatus.PENDING,
      items: [],
    },
  ],
  ...overrides,
});

type Options = {
  settings?: { splitBillEnabled: boolean } | null;
  hasBill?: boolean;
  billStatus?: BillStatus;
  remaining?: number | string;
  splits?: StoredSplit[];
  lines?: LineRow[];
  payingNow?: boolean;
};

function setup(options: Options = {}) {
  const order: string[] = [];
  const store: StoredSplit[] = [...(options.splits ?? [])];
  const settings =
    options.settings === undefined
      ? { splitBillEnabled: true }
      : options.settings;
  const session =
    options.hasBill === false
      ? {
          branchId: 'branch-1',
          branch: { restaurantId: 'rest-1', settings },
          bill: null,
        }
      : {
          branchId: 'branch-1',
          branch: { restaurantId: 'rest-1', settings },
          bill: { id: 'bill-1' },
        };

  jest.mocked(lockAndReadBill).mockImplementation(() => {
    order.push('lock');

    return Promise.resolve({
      id: 'bill-1',
      status: options.billStatus ?? BillStatus.OPEN,
      tableSessionId: 'session-1',
      subtotalAmount: d(27000),
      discountAmount: d(0),
      tipAmount: d(0),
      totalAmount: d(27000),
      remainingAmount: d(options.remaining ?? 27000),
      hasActiveDiscounts: false,
    });
  });

  const billSplitCreate = jest.fn(
    (args: {
      data: {
        splitMode: BillSplitMode;
        createdBySource: string;
        idempotencyKey: string | null;
        participants: {
          create: Array<{
            participantToken: string;
            displayName: string | null;
            allocatedAmount: Prisma.Decimal;
            items?: {
              create: Array<{
                billItemId: string;
                quantity: number;
                amount: Prisma.Decimal;
              }>;
            };
          }>;
        };
      };
    }) => {
      order.push('create');
      const created: StoredSplit = {
        id: `split-${store.length + 1}`,
        status: BillSplitStatus.OPEN,
        splitMode: args.data.splitMode,
        createdBySource: args.data.createdBySource,
        idempotencyKey: args.data.idempotencyKey,
        participants: args.data.participants.create.map((part, index) => ({
          id: `part-${store.length + 1}-${index}`,
          participantToken: part.participantToken,
          displayName: part.displayName,
          allocatedAmount: part.allocatedAmount,
          paidAmount: d(0),
          status: BillSplitParticipantStatus.PENDING,
          items: (part.items?.create ?? []).map((item) => ({
            ...item,
            billItem: {
              description: `Producto ${item.billItemId.slice(0, 4)}`,
            },
          })),
        })),
      };

      store.push(created);

      return Promise.resolve({ ...created, billId: 'bill-1' });
    },
  );
  const billSplitFindMany = jest.fn(() => {
    order.push('findMany');

    return Promise.resolve(
      store.map(({ id, status, createdBySource, idempotencyKey }) => ({
        id,
        status,
        createdBySource,
        idempotencyKey,
      })),
    );
  });
  const billSplitFindUniqueOrThrow = jest.fn(
    ({ where }: { where: { id: string } }) =>
      Promise.resolve({
        ...(store.find((split) => split.id === where.id) as StoredSplit),
        billId: 'bill-1',
      }),
  );
  const billSplitUpdate = jest.fn().mockResolvedValue({});
  const participantFindMany = jest
    .fn()
    .mockResolvedValue([{ id: 'old-p0' }, { id: 'old-p1' }]);
  const participantUpdateMany = jest.fn().mockResolvedValue({ count: 2 });
  const attemptFindFirst = jest
    .fn()
    .mockResolvedValue(options.payingNow ? { id: 'attempt-1' } : null);
  const billItemFindMany = jest.fn().mockResolvedValue(options.lines ?? []);
  const tx = {
    billSplit: {
      findMany: billSplitFindMany,
      findUniqueOrThrow: billSplitFindUniqueOrThrow,
      create: billSplitCreate,
      update: billSplitUpdate,
    },
    billSplitParticipant: {
      findMany: participantFindMany,
      updateMany: participantUpdateMany,
    },
    paymentAttempt: { findFirst: attemptFindFirst },
    billItem: { findMany: billItemFindMany },
  };
  const prisma = {
    tableSession: { findFirst: jest.fn().mockResolvedValue(session) },
    table: { findFirst: jest.fn().mockResolvedValue({ id: 'table-1' }) },
    billSplit: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    bill: { findUniqueOrThrow: jest.fn() },
    $transaction: jest.fn(
      (callback: (client: unknown) => unknown): Promise<unknown> =>
        Promise.resolve(callback(tx)),
    ),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new CreateDinerBillSplitService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );

  return {
    service,
    prisma,
    tx,
    audit,
    order,
    store,
    billSplitCreate,
    billSplitUpdate,
    participantUpdateMany,
    billItemFindMany,
    attemptFindFirst,
  };
}

async function failure(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(HttpException);

  return {
    status: (error as HttpException).getStatus(),
    body: (error as HttpException).getResponse() as Record<string, unknown>,
  };
}

const equal = (people: number, extra: Partial<CreateDinerBillSplitDto> = {}) =>
  ({ mode: 'EQUAL', people, ...extra }) as CreateDinerBillSplitDto;

const items = (
  list: Array<{ billItemId: string; quantity: number }>,
  extra: Partial<CreateDinerBillSplitDto> = {},
) => ({ mode: 'ITEMS', items: list, ...extra }) as CreateDinerBillSplitDto;

describe('CreateDinerBillSplitService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('EQUAL', () => {
    it('creates one share per person, splits the remainder pesos and takes the bill lock first', async () => {
      const ctx = setup({ remaining: 10000 });

      const result = await ctx.service.execute(
        'qr-1',
        equal(3),
        undefined,
        META,
      );

      expect(ctx.order[0]).toBe('lock');
      expect(result.splitMode).toBe(BillSplitMode.BY_AMOUNT);
      expect(result.status).toBe(BillSplitStatus.OPEN);
      expect(result.createdBySource).toBe('DINER');
      expect(result.billRemainingAmount).toBe('10000');
      expect(result.participants.map((part) => part.allocatedAmount)).toEqual([
        '3334',
        '3333',
        '3333',
      ]);
      expect(result.participants.every((part) => part.participantToken)).toBe(
        true,
      );
      expect(result.participants.every((part) => part.items.length === 0)).toBe(
        true,
      );
      expect(ctx.billSplitCreate).toHaveBeenCalledTimes(1);
      const data = ctx.billSplitCreate.mock.calls[0]?.[0].data;

      expect(data?.createdBySource).toBe('DINER');
      expect(data?.idempotencyKey).toBeNull();
    });

    it('splits 27000 between 3 people in exact thirds', async () => {
      const ctx = setup({ remaining: 27000 });

      const result = await ctx.service.execute(
        'qr-1',
        equal(3),
        undefined,
        META,
      );

      expect(result.participants.map((part) => part.allocatedAmount)).toEqual([
        '9000',
        '9000',
        '9000',
      ]);
    });

    it('audits the creation without actor and without participant tokens', async () => {
      const ctx = setup({ remaining: 10000 });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        undefined,
        META,
      );

      expect(ctx.audit.record).toHaveBeenCalledTimes(1);
      const [, input] = ctx.audit.record.mock.calls[0] as [
        unknown,
        Record<string, unknown>,
      ];

      expect(input).toMatchObject({
        restaurantId: 'rest-1',
        branchId: 'branch-1',
        actorStaffUserId: null,
        actorRole: null,
        action: 'BILL_SPLIT_CREATED_BY_DINER',
        entityType: 'BillSplit',
        entityId: 'split-1',
        ip: META.ip,
        userAgent: META.userAgent,
        after: {
          billId: 'bill-1',
          mode: 'EQUAL',
          participantCount: 2,
          amounts: ['5000', '5000'],
          origin: 'DINER',
        },
      });
      const serialized = JSON.stringify(ctx.audit.record.mock.calls);

      for (const part of result.participants) {
        expect(serialized).not.toContain(part.participantToken as string);
      }
    });

    it('rejects a share under the minimum with the numeric minShare', async () => {
      const ctx = setup({ remaining: 1500 });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(4), undefined, META),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({
        code: 'SPLIT_SHARE_TOO_SMALL',
        minShare: 500,
      });
      expect(ctx.billSplitCreate).not.toHaveBeenCalled();
    });

    it('accepts shares of exactly 500 pesos', async () => {
      const ctx = setup({ remaining: 1000 });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        undefined,
        META,
      );

      expect(result.participants.map((part) => part.allocatedAmount)).toEqual([
        '500',
        '500',
      ]);
    });

    it('lets the last share absorb a fractional balance', async () => {
      const ctx = setup({ remaining: '7799.50' });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        undefined,
        META,
      );

      expect(result.participants.map((part) => part.allocatedAmount)).toEqual([
        '3900',
        '3899.5',
      ]);
    });
  });

  describe('ITEMS', () => {
    it('reserves the chosen products in the first share and leaves the rest in a second one', async () => {
      const ctx = setup({
        remaining: 27000,
        lines: [line({ id: ITEM_A, quantity: 2, totalPrice: d(18000) })],
      });

      const result = await ctx.service.execute(
        'qr-1',
        items([{ billItemId: ITEM_A, quantity: 1 }]),
        undefined,
        META,
      );

      expect(result.splitMode).toBe(BillSplitMode.BY_ITEM);
      expect(result.participants).toHaveLength(2);
      expect(result.participants[0]).toMatchObject({
        allocatedAmount: '9000',
        items: [{ billItemId: ITEM_A, quantity: 1, amount: '9000' }],
      });
      expect(result.participants[1]).toMatchObject({
        allocatedAmount: '18000',
        items: [],
      });
      expect(ctx.audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          after: expect.objectContaining({
            mode: 'ITEMS',
            items: [{ billItemId: ITEM_A, quantity: 1 }],
            amounts: ['9000', '18000'],
          }),
        }),
      );
    });

    it('creates a single share when the selection covers the whole balance', async () => {
      const ctx = setup({
        remaining: 18000,
        lines: [line({ id: ITEM_A, quantity: 2, totalPrice: d(18000) })],
      });

      const result = await ctx.service.execute(
        'qr-1',
        items([{ billItemId: ITEM_A, quantity: 2 }]),
        undefined,
        META,
      );

      expect(result.participants).toHaveLength(1);
      expect(result.participants[0]?.allocatedAmount).toBe('18000');
    });

    it('queries only open, unrefunded lines of this bill and ignores cancelled reservations', async () => {
      const ctx = setup({
        remaining: 27000,
        lines: [line({ id: ITEM_A })],
      });

      await ctx.service.execute(
        'qr-1',
        items([{ billItemId: ITEM_A, quantity: 1 }]),
        undefined,
        META,
      );

      expect(ctx.billItemFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            billId: 'bill-1',
            status: 'OPEN',
            refundedQuantity: 0,
            id: { in: [ITEM_A] },
          }),
          relationLoadStrategy: 'join',
          select: expect.objectContaining({
            splitClaims: expect.objectContaining({
              where: {
                participant: { status: { not: 'CANCELLED' } },
              },
            }),
          }),
        }),
      );
    });

    it('treats a product of another bill like an unavailable one', async () => {
      const ctx = setup({ remaining: 27000, lines: [] });

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_B, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SPLIT_ITEM_UNAVAILABLE',
        billItemId: ITEM_B,
        availableQuantity: 0,
      });
      expect(ctx.billSplitCreate).not.toHaveBeenCalled();
    });

    it('rejects a quantity above the available one and reports it', async () => {
      const ctx = setup({
        remaining: 27000,
        lines: [
          line({
            id: ITEM_A,
            quantity: 3,
            totalPrice: d(27000),
            splitClaims: [{ quantity: 1, amount: d(9000) }],
          }),
        ],
      });

      const { body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 3 }]),
          undefined,
          META,
        ),
      );

      expect(body).toMatchObject({
        code: 'SPLIT_ITEM_UNAVAILABLE',
        availableQuantity: 2,
      });
    });

    it('counts a paid share reservation as taken', async () => {
      const ctx = setup({
        remaining: 18000,
        lines: [
          line({
            id: ITEM_A,
            quantity: 1,
            totalPrice: d(9000),
            splitClaims: [{ quantity: 1, amount: d(9000) }],
          }),
        ],
      });

      const { body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(body).toMatchObject({
        code: 'SPLIT_ITEM_UNAVAILABLE',
        availableQuantity: 0,
      });
    });

    it('leaves nothing available when a later discount drops the net under the reserved amount', async () => {
      const ctx = setup({
        remaining: 10000,
        lines: [
          line({
            id: ITEM_A,
            quantity: 2,
            totalPrice: d(10000),
            discountAmount: d(8000),
            splitClaims: [{ quantity: 1, amount: d(5000) }],
          }),
        ],
      });

      const { body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(body).toMatchObject({
        code: 'SPLIT_ITEM_UNAVAILABLE',
        availableQuantity: 0,
      });
    });

    it('prices the last free unit with the exact remainder of the line', async () => {
      const ctx = setup({
        remaining: 10000,
        lines: [
          line({
            id: ITEM_A,
            quantity: 3,
            totalPrice: d(10000),
            splitClaims: [
              { quantity: 1, amount: d(3333) },
              { quantity: 1, amount: d(3333) },
            ],
          }),
        ],
      });

      const result = await ctx.service.execute(
        'qr-1',
        items([{ billItemId: ITEM_A, quantity: 1 }]),
        undefined,
        META,
      );

      expect(result.participants[0]?.allocatedAmount).toBe('3334');
    });

    it('rejects a selection above the locked balance with the balance as a string', async () => {
      const ctx = setup({
        remaining: 5000,
        lines: [line({ id: ITEM_A, quantity: 2, totalPrice: d(18000) })],
      });

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SPLIT_SELECTION_EXCEEDS_BALANCE',
        remainingAmount: '5000',
      });
    });

    it('rejects a selection under the minimum share', async () => {
      const ctx = setup({
        remaining: 5000,
        lines: [line({ id: ITEM_A, quantity: 1, totalPrice: d(400) })],
      });

      const { body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(body).toMatchObject({
        code: 'SPLIT_SHARE_TOO_SMALL',
        minShare: 500,
      });
    });

    it('rejects a rest between 1 and 499 pesos', async () => {
      const ctx = setup({
        remaining: 10000,
        lines: [line({ id: ITEM_A, quantity: 1, totalPrice: d(9700) })],
      });

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          undefined,
          META,
        ),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({
        code: 'SPLIT_REST_TOO_SMALL',
        minShare: 500,
      });
    });

    it('rejects a repeated product id before touching the database', async () => {
      const ctx = setup();

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([
            { billItemId: ITEM_A, quantity: 1 },
            { billItemId: ITEM_A, quantity: 1 },
          ]),
          undefined,
          META,
        ),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SPLIT_ITEMS_INVALID' });
      expect(ctx.prisma.tableSession.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('body shape', () => {
    it('rejects items together with mode EQUAL', async () => {
      const ctx = setup();

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          equal(3, { items: [{ billItemId: ITEM_A, quantity: 1 }] }),
          undefined,
          META,
        ),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects people together with mode ITEMS', async () => {
      const ctx = setup();

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }], { people: 3 }),
          undefined,
          META,
        ),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('preconditions', () => {
    it('answers QR_BILL_NOT_FOUND when the table has no bill', async () => {
      const ctx = setup({ hasBill: false });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(404);
      expect(body).toMatchObject({ code: 'QR_BILL_NOT_FOUND' });
    });

    it.each([[null], [{ splitBillEnabled: false }]])(
      'answers SPLIT_BILL_DISABLED when the branch settings are %j',
      async (settings) => {
        const ctx = setup({ settings });

        const { status, body } = await failure(
          ctx.service.execute('qr-1', equal(2), undefined, META),
        );

        expect(status).toBe(409);
        expect(body).toMatchObject({ code: 'SPLIT_BILL_DISABLED' });
        expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('answers BILL_NOT_SPLITTABLE for a paid bill', async () => {
      const ctx = setup({ billStatus: BillStatus.PAID });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({ code: 'BILL_NOT_SPLITTABLE' });
    });

    it('answers SPLIT_NO_BALANCE when nothing is left to pay', async () => {
      const ctx = setup({ remaining: 0 });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SPLIT_NO_BALANCE' });
    });
  });

  describe('active split', () => {
    it('answers SPLIT_ALREADY_ACTIVE with canReplace true for a diner split', async () => {
      const ctx = setup({ splits: [storedSplit()] });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SPLIT_ALREADY_ACTIVE',
        canReplace: true,
      });
      expect(ctx.billSplitCreate).not.toHaveBeenCalled();
    });

    it('answers SPLIT_ALREADY_ACTIVE with canReplace false for a staff split', async () => {
      const ctx = setup({
        splits: [storedSplit({ createdBySource: 'STAFF' })],
      });

      const { body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(body).toMatchObject({
        code: 'SPLIT_ALREADY_ACTIVE',
        canReplace: false,
      });
    });

    it('refuses to replace a split created by staff', async () => {
      const ctx = setup({
        splits: [storedSplit({ createdBySource: 'STAFF' })],
      });

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          equal(2, { replaceActive: true }),
          undefined,
          META,
        ),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({ code: 'SPLIT_REPLACE_NOT_ALLOWED' });
      expect(ctx.billSplitUpdate).not.toHaveBeenCalled();
    });

    it('replaces a diner split: cancels the unpaid shares, creates the new one and audits both', async () => {
      const ctx = setup({ remaining: 10000, splits: [storedSplit()] });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2, { replaceActive: true }),
        undefined,
        META,
      );

      expect(ctx.billSplitUpdate).toHaveBeenCalledWith({
        where: { id: 'split-old' },
        data: { status: BillSplitStatus.CANCELLED },
      });
      expect(ctx.participantUpdateMany).toHaveBeenCalledWith({
        where: {
          billSplitId: 'split-old',
          status: {
            in: [
              BillSplitParticipantStatus.PENDING,
              BillSplitParticipantStatus.PARTIALLY_PAID,
              BillSplitParticipantStatus.FAILED,
            ],
          },
        },
        data: { status: BillSplitParticipantStatus.CANCELLED },
      });
      expect(ctx.billSplitCreate).toHaveBeenCalledTimes(1);
      expect(result.billSplitId).toBe('split-2');
      expect(
        ctx.audit.record.mock.calls.map(
          (call) => (call[1] as { action: string }).action,
        ),
      ).toEqual([
        'BILL_SPLIT_REPLACED_BY_DINER',
        'BILL_SPLIT_CREATED_BY_DINER',
      ]);
      expect(ctx.audit.record.mock.calls[0]?.[1]).toMatchObject({
        after: {
          billId: 'bill-1',
          previousSplitId: 'split-old',
          splitId: 'split-2',
          origin: 'DINER',
        },
      });
    });

    it('releases the replaced reservations before pricing the new selection', async () => {
      const ctx = setup({
        remaining: 27000,
        splits: [storedSplit({ splitMode: BillSplitMode.BY_ITEM })],
        lines: [line({ id: ITEM_A })],
      });

      await ctx.service.execute(
        'qr-1',
        items([{ billItemId: ITEM_A, quantity: 1 }], { replaceActive: true }),
        undefined,
        META,
      );

      const updateOrder = ctx.billSplitUpdate.mock.invocationCallOrder[0] ?? 0;
      const linesOrder = ctx.billItemFindMany.mock.invocationCallOrder[0] ?? 0;

      expect(updateOrder).toBeGreaterThan(0);
      expect(updateOrder).toBeLessThan(linesOrder);
    });

    it('blocks the replacement while a diner is completing an online payment', async () => {
      const ctx = setup({ splits: [storedSplit()], payingNow: true });

      const { status, body } = await failure(
        ctx.service.execute(
          'qr-1',
          equal(2, { replaceActive: true }),
          undefined,
          META,
        ),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({ code: 'SPLIT_PAYMENT_PENDING' });
      expect(ctx.billSplitUpdate).not.toHaveBeenCalled();
      expect(ctx.billSplitCreate).not.toHaveBeenCalled();
    });

    it('ignores cancelled and paid splits when looking for the active one', async () => {
      const ctx = setup({
        remaining: 10000,
        splits: [
          storedSplit({ id: 'split-c', status: BillSplitStatus.CANCELLED }),
          storedSplit({ id: 'split-p', status: BillSplitStatus.PAID }),
        ],
      });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        undefined,
        META,
      );

      expect(result.participants).toHaveLength(2);
    });
  });

  describe('limit per bill', () => {
    const many = (diners: number, staff = 0) => [
      ...Array.from({ length: diners }, (_, index) =>
        storedSplit({
          id: `diner-${index}`,
          status:
            index === 0 ? BillSplitStatus.CANCELLED : BillSplitStatus.PAID,
        }),
      ),
      ...Array.from({ length: staff }, (_, index) =>
        storedSplit({
          id: `staff-${index}`,
          createdBySource: 'STAFF',
          status: BillSplitStatus.CANCELLED,
        }),
      ),
    ];

    it('refuses the 31st diner split counting cancelled ones', async () => {
      const ctx = setup({ remaining: 10000, splits: many(30) });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'DINER_SPLIT_LIMIT_REACHED',
        maxPerBill: 30,
      });
    });

    it('accepts the 30th diner split and does not count staff splits', async () => {
      const ctx = setup({ remaining: 10000, splits: many(29, 12) });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        undefined,
        META,
      );

      expect(result.participants).toHaveLength(2);
    });
  });

  describe('idempotency', () => {
    const KEY = 'attempt-key-00000001';

    it('stores the key on the new split', async () => {
      const ctx = setup({ remaining: 10000 });

      await ctx.service.execute('qr-1', equal(2), KEY, META);

      expect(ctx.billSplitCreate.mock.calls[0]?.[0].data.idempotencyKey).toBe(
        KEY,
      );
    });

    it('returns the existing split for the same key and body without inserting', async () => {
      const ctx = setup({
        remaining: 10000,
        splits: [storedSplit({ idempotencyKey: KEY })],
      });

      const result = await ctx.service.execute('qr-1', equal(2), KEY, META);

      expect(result.billSplitId).toBe('split-old');
      expect(ctx.billSplitCreate).not.toHaveBeenCalled();
      expect(ctx.audit.record).not.toHaveBeenCalled();
    });

    it('still replays when the earlier split was cancelled meanwhile', async () => {
      const ctx = setup({
        remaining: 10000,
        splits: [
          storedSplit({
            idempotencyKey: KEY,
            status: BillSplitStatus.CANCELLED,
          }),
        ],
      });

      const result = await ctx.service.execute('qr-1', equal(2), KEY, META);

      expect(result.billSplitId).toBe('split-old');
      expect(result.status).toBe(BillSplitStatus.CANCELLED);
    });

    it('rejects the same key with a different number of people', async () => {
      const ctx = setup({
        remaining: 10000,
        splits: [storedSplit({ idempotencyKey: KEY })],
      });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(3), KEY, META),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({ code: 'SPLIT_IDEMPOTENCY_KEY_REUSED' });
    });

    it('rejects the same key with another mode or other products', async () => {
      const chosen = storedSplit({
        idempotencyKey: KEY,
        splitMode: BillSplitMode.BY_ITEM,
        participants: [
          {
            id: 'p0',
            participantToken: 't0',
            displayName: null,
            allocatedAmount: d(9000),
            paidAmount: d(0),
            status: BillSplitParticipantStatus.PENDING,
            items: [
              {
                billItemId: ITEM_A,
                quantity: 1,
                amount: d(9000),
                billItem: { description: 'Pisco' },
              },
            ],
          },
        ],
      });

      const sameItems = setup({ splits: [chosen] });

      await expect(
        sameItems.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_A, quantity: 1 }]),
          KEY,
          META,
        ),
      ).resolves.toMatchObject({ billSplitId: 'split-old' });

      const otherItems = setup({ splits: [chosen] });
      const other = await failure(
        otherItems.service.execute(
          'qr-1',
          items([{ billItemId: ITEM_B, quantity: 1 }]),
          KEY,
          META,
        ),
      );

      expect(other.body).toMatchObject({
        code: 'SPLIT_IDEMPOTENCY_KEY_REUSED',
      });

      const otherMode = setup({ splits: [chosen] });
      const mode = await failure(
        otherMode.service.execute('qr-1', equal(2), KEY, META),
      );

      expect(mode.body).toMatchObject({ code: 'SPLIT_IDEMPOTENCY_KEY_REUSED' });
    });

    it('creates a single split for two serial calls with the same key', async () => {
      const ctx = setup({ remaining: 10000 });

      const first = await ctx.service.execute('qr-1', equal(2), KEY, META);
      const second = await ctx.service.execute('qr-1', equal(2), KEY, META);

      expect(second.billSplitId).toBe(first.billSplitId);
      expect(ctx.billSplitCreate).toHaveBeenCalledTimes(1);
      expect(ctx.store).toHaveLength(1);
    });
  });

  describe('unique violations', () => {
    const p2002 = () =>
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      });

    it('recovers outside the transaction as SPLIT_ALREADY_ACTIVE', async () => {
      const ctx = setup({ remaining: 10000 });

      ctx.prisma.$transaction.mockRejectedValueOnce(p2002());
      ctx.prisma.billSplit.findFirst.mockResolvedValue({
        createdBySource: 'DINER',
      });

      const { status, body } = await failure(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      );

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SPLIT_ALREADY_ACTIVE',
        canReplace: true,
      });
    });

    it('returns the split that won the race when the key matches', async () => {
      const ctx = setup({ remaining: 10000 });
      const winner = storedSplit({ idempotencyKey: 'race-key-00000001' });

      ctx.prisma.$transaction.mockRejectedValueOnce(p2002());
      ctx.prisma.billSplit.findUnique.mockResolvedValue({
        ...winner,
        billId: 'bill-1',
      });
      ctx.prisma.bill.findUniqueOrThrow.mockResolvedValue({
        remainingAmount: d(10000),
      });

      const result = await ctx.service.execute(
        'qr-1',
        equal(2),
        'race-key-00000001',
        META,
      );

      expect(result.billSplitId).toBe('split-old');
    });

    it('rethrows any other error untouched', async () => {
      const ctx = setup({ remaining: 10000 });
      const boom = new Error('boom');

      ctx.prisma.$transaction.mockRejectedValueOnce(boom);

      await expect(
        ctx.service.execute('qr-1', equal(2), undefined, META),
      ).rejects.toBe(boom);
    });
  });
});
