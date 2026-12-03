import { ConflictException } from '@nestjs/common';
import { BillItemStatus, BillStatus, Prisma } from '@prisma/client';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { voidOrderItemsFromBill } from './void-order-items-from-bill';

const refreshBillDiscountsMock = jest.fn();

jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: (...args: unknown[]): unknown =>
    refreshBillDiscountsMock(...args),
}));

const dec = (value: number) => new Prisma.Decimal(value);

describe('voidOrderItemsFromBill', () => {
  const arrange = (options: {
    refundedLines?: number;
    bill: { total: number; remaining: number; tip?: number };
    openItemTotals: number[];
    discount?: number;
    status?: BillStatus;
  }) => {
    refreshBillDiscountsMock.mockResolvedValue(dec(options.discount ?? 0));

    const billItemUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const billUpdate = jest.fn().mockResolvedValue({});
    const tx = {
      billItem: {
        count: jest.fn().mockResolvedValue(options.refundedLines ?? 0),
        updateMany: billItemUpdateMany,
        findMany: jest.fn().mockResolvedValue(
          options.openItemTotals.map((totalPrice) => ({
            totalPrice: dec(totalPrice),
          })),
        ),
      },
      bill: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'bill-1',
          status: options.status ?? BillStatus.OPEN,
          tipAmount: dec(options.bill.tip ?? 0),
          totalAmount: dec(options.bill.total),
          remainingAmount: dec(options.bill.remaining),
        }),
        update: billUpdate,
      },
    } as unknown as Prisma.TransactionClient;

    return { tx, billItemUpdateMany, billUpdate };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('voids only the open lines of the given items and lowers total and remaining', async () => {
    const { tx, billItemUpdateMany, billUpdate } = arrange({
      bill: { total: 6100, remaining: 6100 },
      openItemTotals: [3000],
    });

    const result = await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

    expect(billItemUpdateMany).toHaveBeenCalledWith({
      where: {
        billId: 'bill-1',
        orderItemId: { in: ['item-2'] },
        status: BillItemStatus.OPEN,
      },
      data: { status: BillItemStatus.VOID },
    });
    expect(billUpdate).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        subtotalAmount: dec(3000),
        totalAmount: dec(3000),
        remainingAmount: dec(3000),
        status: BillStatus.OPEN,
      }),
    });
    expect(result).toEqual({
      before: { totalAmount: '6100', remainingAmount: '6100' },
      after: { totalAmount: '3000', remainingAmount: '3000' },
    });
  });

  it('keeps the tip and the discounts in the recomputed total', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9500, remaining: 9500, tip: 500 },
      openItemTotals: [6000],
      discount: 1000,
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']);

    expect(billUpdate).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        subtotalAmount: dec(6000),
        discountAmount: dec(1000),
        totalAmount: dec(5500),
        remainingAmount: dec(5500),
      }),
    });
  });

  it('closes the bill amounts at zero when every line is voided on an unpaid bill', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 3100, remaining: 3100 },
      openItemTotals: [],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']);

    expect(billUpdate).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        totalAmount: dec(0),
        remainingAmount: dec(0),
        status: BillStatus.OPEN,
      }),
    });
  });

  it('marks the bill partially paid when something was already collected', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9000, remaining: 5000 },
      openItemTotals: [6000],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']);

    expect(billUpdate).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: expect.objectContaining({
        totalAmount: dec(6000),
        remainingAmount: dec(2000),
        status: BillStatus.PARTIALLY_PAID,
      }),
    });
  });

  it.each([BillStatus.ABANDONED, BillStatus.VOID])(
    'keeps a %s bill in its status while the amounts shrink',
    async (status) => {
      const { tx, billUpdate } = arrange({
        status,
        bill: { total: 6100, remaining: 6100 },
        openItemTotals: [3000],
      });

      await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

      expect(billUpdate).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: expect.objectContaining({ totalAmount: dec(3000), status }),
      });
    },
  );

  it('reconciles the bill split after rewriting the amounts', async () => {
    const { tx } = arrange({
      bill: { total: 6100, remaining: 6100 },
      openItemTotals: [3000],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

    expect(reconcileBillSplit).toHaveBeenCalledWith(tx, 'bill-1');
  });

  it('refuses with REFUND_REQUIRED and writes nothing when the payments exceed the new total', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9000, remaining: 0 },
      openItemTotals: [6000],
    });

    const error = await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect(
      ((error as ConflictException).getResponse() as { code: string }).code,
    ).toBe('REFUND_REQUIRED');
    expect(billUpdate).not.toHaveBeenCalled();
  });

  it('refuses with ORDER_HAS_REFUNDED_ITEMS before touching any line', async () => {
    const { tx, billItemUpdateMany } = arrange({
      refundedLines: 1,
      bill: { total: 9000, remaining: 9000 },
      openItemTotals: [],
    });

    const error = await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect(
      ((error as ConflictException).getResponse() as { code: string }).code,
    ).toBe('ORDER_HAS_REFUNDED_ITEMS');
    expect(billItemUpdateMany).not.toHaveBeenCalled();
  });
});
