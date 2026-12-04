import type { Prisma } from '@prisma/client';
import {
  BillSplitParticipantStatus,
  BillStatus,
  TerminalChargeStatus,
} from '@prisma/client';
import {
  assertSplitAllowsDiscountChange,
  lockDiscountBill,
  readDiscountGuards,
} from './bill-discount-support';

const BILL = '22222222-2222-4222-8222-222222222222';
const BRANCH = '11111111-1111-4111-8111-111111111111';

function buildTx(rows: unknown[]) {
  const queryRaw = jest.fn().mockResolvedValue(rows);

  return {
    tx: { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient,
    queryRaw,
  };
}

describe('lockDiscountBill', () => {
  const row = {
    id: BILL,
    tableSessionId: 'session-1',
    branchId: BRANCH,
    status: BillStatus.PARTIALLY_PAID,
    subtotalAmount: '10000.00',
    discountAmount: '500.00',
    tipAmount: '1000.00',
    totalAmount: '10500.00',
    remainingAmount: '6500.00',
    refundedAmount: '0.00',
  };

  it('locks the bill of the branch for update and returns it with decimal amounts', async () => {
    const { tx, queryRaw } = buildTx([row]);

    const bill = await lockDiscountBill(tx, BRANCH, BILL);

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('FOR NO KEY UPDATE');
    expect(statement.sql).toContain('branch_id');
    expect(statement.values).toEqual([BILL, BRANCH]);
    expect(bill.status).toBe(BillStatus.PARTIALLY_PAID);
    expect(bill.remainingAmount.toString()).toBe('6500');
    expect(bill.tipAmount.toString()).toBe('1000');
    expect(bill.refundedAmount.toString()).toBe('0');
    expect(bill.tableSessionId).toBe('session-1');
  });

  it('answers 404 BILL_NOT_FOUND when the bill is missing or belongs to another branch', async () => {
    const { tx } = buildTx([]);

    await expect(lockDiscountBill(tx, BRANCH, BILL)).rejects.toMatchObject({
      status: 404,
      response: { code: 'BILL_NOT_FOUND' },
    });
  });
});

describe('readDiscountGuards', () => {
  const empty = {
    activeChargeStatus: null,
    pendingPayments: 0,
    settings: null,
    activeSplit: null,
    actor: null,
    approver: null,
  };

  it('reads terminal charge, pending attempts, thresholds, split and names in a single statement', async () => {
    const { tx, queryRaw } = buildTx([
      {
        activeChargeStatus: TerminalChargeStatus.UNKNOWN,
        pendingPayments: 2,
        settings: { percent: '15.00', amount: '20000.00' },
        activeSplit: { id: 'split-1', hasPayments: true },
        actor: { firstName: 'Ana', lastName: 'Perez' },
        approver: { firstName: 'Admin', lastName: 'Uno' },
      },
    ]);

    const guards = await readDiscountGuards(tx, BRANCH, BILL, {
      actorStaffUserId: 'staff-1',
      approverStaffUserId: 'admin-1',
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(guards.activeChargeStatus).toBe(TerminalChargeStatus.UNKNOWN);
    expect(guards.pendingPayments).toBe(2);
    expect(guards.settings?.percent?.toString()).toBe('15');
    expect(guards.settings?.amount?.toString()).toBe('20000');
    expect(guards.activeSplit).toEqual({ id: 'split-1', hasPayments: true });
    expect(guards.actor).toEqual({ firstName: 'Ana', lastName: 'Perez' });
    expect(guards.approver).toEqual({ firstName: 'Admin', lastName: 'Uno' });
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('FROM terminal_charges');
    expect(statement.sql).toContain('FROM payment_attempts');
    expect(statement.sql).toContain('FROM branch_settings');
    expect(statement.sql).toContain('FROM bill_splits');
    expect(statement.sql).toContain('FROM staff_users');
    expect(statement.values).toEqual(
      expect.arrayContaining([
        BILL,
        BRANCH,
        'staff-1',
        'admin-1',
        'PENDING',
        'OPEN',
        'PARTIALLY_PAID',
        TerminalChargeStatus.PENDING,
        TerminalChargeStatus.SENT,
        TerminalChargeStatus.UNKNOWN,
      ]),
    );
  });

  it('keeps the approval thresholds null when settings exist without them', async () => {
    const { tx } = buildTx([
      { ...empty, settings: { percent: null, amount: null } },
    ]);

    const guards = await readDiscountGuards(tx, BRANCH, BILL, {
      actorStaffUserId: 'staff-1',
      approverStaffUserId: null,
    });

    expect(guards.settings).toEqual({ percent: null, amount: null });
  });

  it('leaves settings null when the branch has none so the caller applies its default', async () => {
    const { tx, queryRaw } = buildTx([empty]);

    const guards = await readDiscountGuards(tx, BRANCH, BILL, {
      actorStaffUserId: 'staff-1',
      approverStaffUserId: null,
    });

    expect(guards).toEqual(empty);
    expect((queryRaw.mock.calls[0][0] as Prisma.Sql).values).toContain(null);
  });

  it('answers all clear when the query returns no row', async () => {
    const { tx } = buildTx([]);

    await expect(
      readDiscountGuards(tx, BRANCH, BILL, {
        actorStaffUserId: 'staff-1',
        approverStaffUserId: null,
      }),
    ).resolves.toEqual(empty);
  });

  it('only treats active splits as relevant', async () => {
    const { tx, queryRaw } = buildTx([empty]);

    await readDiscountGuards(tx, BRANCH, BILL, {
      actorStaffUserId: 'staff-1',
      approverStaffUserId: null,
    });

    const values = (queryRaw.mock.calls[0][0] as Prisma.Sql).values;
    expect(values).not.toContain('CANCELLED');
    expect(values).not.toContain(BillSplitParticipantStatus.PAID);
  });
});

describe('assertSplitAllowsDiscountChange', () => {
  it('lets a split without payments through', () => {
    expect(() =>
      assertSplitAllowsDiscountChange({ hasPayments: false }),
    ).not.toThrow();
  });

  it('answers 409 DISCOUNT_BILL_HAS_ACTIVE_SPLIT when a participant already paid', () => {
    expect.assertions(1);

    try {
      assertSplitAllowsDiscountChange({ hasPayments: true });
    } catch (error) {
      expect(error).toMatchObject({
        status: 409,
        response: { code: 'DISCOUNT_BILL_HAS_ACTIVE_SPLIT' },
      });
    }
  });
});
