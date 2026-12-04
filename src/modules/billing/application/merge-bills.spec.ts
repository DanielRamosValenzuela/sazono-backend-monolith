import { ConflictException } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';
import type { BillContext } from './lock-bill-context';
import { deriveBillStatus, mergeBillInto } from './merge-bills';

const decimal = (value: number) => new Prisma.Decimal(value);
const NOW = new Date('2026-12-04T20:00:00.000Z');

const context = (overrides: Partial<BillContext> = {}): BillContext => ({
  id: 'bill-source',
  status: BillStatus.OPEN,
  tipAmount: decimal(0),
  totalAmount: decimal(4500),
  remainingAmount: decimal(4500),
  activeChargeStatus: null,
  hasActiveDiscounts: false,
  hasActiveSplit: false,
  ...overrides,
});

function makeTx(
  rows: Array<{ id: string; subtotal: number; discount?: number }>,
) {
  const tx = {
    bill: {
      findMany: jest.fn().mockResolvedValue(
        rows.map((row) => ({
          id: row.id,
          subtotalAmount: decimal(row.subtotal),
          discountAmount: decimal(row.discount ?? 0),
        })),
      ),
      update: jest.fn().mockResolvedValue({}),
    },
    order: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    billItem: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
    paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    billDiscount: { updateMany: jest.fn() },
  };

  return { tx, client: tx as unknown as Prisma.TransactionClient };
}

const input = (overrides: Record<string, unknown> = {}) => ({
  source: context(),
  target: context({
    id: 'bill-target',
    tipAmount: decimal(0),
    totalAmount: decimal(10000),
    remainingAmount: decimal(10000),
  }),
  targetSessionId: 'session-target',
  actorStaffUserId: 'staff-1',
  closeReason: 'Cuenta unida a la mesa 7 (cuenta #12)',
  now: NOW,
  ...overrides,
});

describe('deriveBillStatus', () => {
  it('is OPEN without payments, PAID when nothing remains and PARTIALLY_PAID otherwise', () => {
    expect(deriveBillStatus(decimal(0), decimal(5000))).toBe(BillStatus.OPEN);
    expect(deriveBillStatus(decimal(5000), decimal(0))).toBe(BillStatus.PAID);
    expect(deriveBillStatus(decimal(3000), decimal(2000))).toBe(
      BillStatus.PARTIALLY_PAID,
    );
  });
});

describe('mergeBillInto', () => {
  it('moves orders, lines, attempts and payments to the target bill and session', async () => {
    const { tx, client } = makeTx([
      { id: 'bill-source', subtotal: 4500 },
      { id: 'bill-target', subtotal: 10000 },
    ]);

    await mergeBillInto(client, input());

    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { billId: 'bill-source' },
      data: { billId: 'bill-target', tableSessionId: 'session-target' },
    });
    expect(tx.billItem.updateMany).toHaveBeenCalledWith({
      where: { billId: 'bill-source' },
      data: { billId: 'bill-target' },
    });
    expect(tx.paymentAttempt.updateMany).toHaveBeenCalledWith({
      where: { billId: 'bill-source' },
      data: { billId: 'bill-target' },
    });
    expect(tx.payment.updateMany).toHaveBeenCalledWith({
      where: { billId: 'bill-source' },
      data: { billId: 'bill-target' },
    });
    expect(tx.billDiscount.updateMany).not.toHaveBeenCalled();
  });

  it('adds the subtotals to a target without payments and leaves it OPEN', async () => {
    const { tx, client } = makeTx([
      { id: 'bill-source', subtotal: 4500 },
      { id: 'bill-target', subtotal: 10000 },
    ]);

    const result = await mergeBillInto(client, input());

    expect(result.mergedOrderCount).toBe(2);
    expect(result.mergedItemCount).toBe(3);
    expect(result.mergedAmount.toString()).toBe('4500');
    expect(result.newTotal.toString()).toBe('14500');
    expect(result.newRemaining.toString()).toBe('14500');
    expect(result.newStatus).toBe(BillStatus.OPEN);

    const targetUpdate = tx.bill.update.mock.calls.find(
      ([args]) => args.where.id === 'bill-target',
    )?.[0];

    expect(targetUpdate.data.subtotalAmount.toString()).toBe('14500');
    expect(targetUpdate.data.status).toBe(BillStatus.OPEN);
  });

  it('keeps the tip and the amount already paid of a partially paid target', async () => {
    const { client } = makeTx([
      { id: 'bill-source', subtotal: 4500 },
      { id: 'bill-target', subtotal: 10000 },
    ]);

    const result = await mergeBillInto(
      client,
      input({
        target: context({
          id: 'bill-target',
          status: BillStatus.PARTIALLY_PAID,
          tipAmount: decimal(1000),
          totalAmount: decimal(11000),
          remainingAmount: decimal(8000),
        }),
      }),
    );

    expect(result.newTotal.toString()).toBe('15500');
    expect(result.newRemaining.toString()).toBe('12500');
    expect(result.newStatus).toBe(BillStatus.PARTIALLY_PAID);
  });

  it('turns the source bill into an empty VOID with the reason and the actor', async () => {
    const { tx, client } = makeTx([
      { id: 'bill-source', subtotal: 4500 },
      { id: 'bill-target', subtotal: 10000 },
    ]);

    await mergeBillInto(client, input());

    const sourceUpdate = tx.bill.update.mock.calls.find(
      ([args]) => args.where.id === 'bill-source',
    )?.[0];

    expect(sourceUpdate.data).toEqual({
      status: BillStatus.VOID,
      subtotalAmount: 0,
      taxAmount: 0,
      totalAmount: 0,
      remainingAmount: 0,
      discountAmount: 0,
      closeReason: 'Cuenta unida a la mesa 7 (cuenta #12)',
      closedAt: NOW,
      resolvedByStaffUserId: 'staff-1',
    });
  });

  it.each(['bill-source', 'bill-target'])(
    'refuses and writes nothing when %s still carries a discount amount',
    async (billId) => {
      const { tx, client } = makeTx([
        {
          id: 'bill-source',
          subtotal: 4500,
          discount: billId === 'bill-source' ? 500 : 0,
        },
        {
          id: 'bill-target',
          subtotal: 10000,
          discount: billId === 'bill-target' ? 500 : 0,
        },
      ]);

      const error = await mergeBillInto(client, input()).catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({
        code: 'MERGE_BILL_HAS_DISCOUNT',
      });
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.bill.update).not.toHaveBeenCalled();
    },
  );

  it('answers a missing bill row as a bill-less session without writing', async () => {
    const { tx, client } = makeTx([{ id: 'bill-source', subtotal: 4500 }]);

    const error = await mergeBillInto(client, input()).catch((e) => e);

    expect(error.getResponse()).toMatchObject({
      code: 'MERGE_SESSION_WITHOUT_BILL',
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });
});
