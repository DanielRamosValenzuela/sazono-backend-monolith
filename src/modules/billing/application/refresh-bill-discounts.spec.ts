import {
  BillItemStatus,
  DiscountType,
  Prisma,
  type BillDiscount,
} from '@prisma/client';
import { refreshBillDiscounts } from './refresh-bill-discounts';

const d = (value: number) => new Prisma.Decimal(value);

function discount(overrides: Partial<BillDiscount> = {}): BillDiscount {
  return {
    id: 'discount-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
    billId: 'bill-1',
    billItemId: null,
    type: DiscountType.PERCENT,
    value: d(10),
    amount: d(0),
    appliedByStaffUserId: 'staff-1',
    ...overrides,
  } as BillDiscount;
}

const items = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    totalPrice: d(6000),
    status: BillItemStatus.OPEN,
    discountAmount: d(0),
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    totalPrice: d(4000),
    status: BillItemStatus.OPEN,
    discountAmount: d(0),
  },
];

function buildTx() {
  return {
    billItem: { update: jest.fn().mockResolvedValue({}) },
    billDiscount: { update: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(2),
  };
}

describe('refreshBillDiscounts line allocations', () => {
  it('updates each changed line separately by default', async () => {
    const tx = buildTx();

    const total = await refreshBillDiscounts(
      tx as unknown as Prisma.TransactionClient,
      'bill-1',
      {
        preloaded: { active: [discount({ amount: d(1000) })], items },
      },
    );

    expect(total.toString()).toBe('1000');
    expect(tx.billItem.update).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('writes every changed line in a single statement when batching is requested', async () => {
    const tx = buildTx();

    await refreshBillDiscounts(
      tx as unknown as Prisma.TransactionClient,
      'bill-1',
      {
        preloaded: { active: [discount({ amount: d(1000) })], items },
        batchItemUpdates: true,
      },
    );

    expect(tx.billItem.update).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const statement = tx.$executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('UPDATE bill_items');
    expect(statement.sql).toContain('VALUES');
    expect(statement.values).toEqual([items[0].id, '600', items[1].id, '400']);
  });

  it('writes nothing when no line allocation changed', async () => {
    const tx = buildTx();

    await refreshBillDiscounts(
      tx as unknown as Prisma.TransactionClient,
      'bill-1',
      {
        preloaded: {
          active: [discount({ amount: d(1000) })],
          items: [
            { ...items[0], discountAmount: d(600) },
            { ...items[1], discountAmount: d(400) },
          ],
        },
        batchItemUpdates: true,
      },
    );

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.billItem.update).not.toHaveBeenCalled();
  });
});
