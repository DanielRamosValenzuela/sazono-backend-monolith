import { ConflictException } from '@nestjs/common';
import { BillItemStatus, BillStatus, Prisma } from '@prisma/client';
import type { BillContext } from '../../billing/application/lock-bill-context';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import {
  type BillLineRow,
  voidOrderItemsFromBill,
} from './void-order-items-from-bill';

const refreshBillDiscountsMock = jest.fn();

jest.mock('../../payments/application/reconcile-bill-split', () => ({
  reconcileBillSplit: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: (...args: unknown[]): unknown =>
    refreshBillDiscountsMock(...args),
}));

const dec = (value: number) => new Prisma.Decimal(value);

const line = (
  id: string,
  orderItemId: string | null,
  total: number,
  overrides: Partial<BillLineRow> = {},
): BillLineRow => ({
  id,
  orderItemId,
  status: BillItemStatus.OPEN,
  quantity: 1,
  refundedQuantity: 0,
  totalPrice: dec(total),
  discountAmount: dec(0),
  ...overrides,
});

describe('voidOrderItemsFromBill', () => {
  const arrange = (options: {
    lines: BillLineRow[];
    bill: { total: number; remaining: number; tip?: number };
    discount?: number;
    status?: BillStatus;
  }) => {
    refreshBillDiscountsMock.mockResolvedValue(dec(options.discount ?? 0));

    const billItemUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const billItemFindMany = jest.fn().mockResolvedValue(options.lines);
    const billUpdate = jest.fn().mockResolvedValue({});
    const billFindUniqueOrThrow = jest.fn().mockResolvedValue({
      id: 'bill-1',
      status: options.status ?? BillStatus.OPEN,
      tipAmount: dec(options.bill.tip ?? 0),
      totalAmount: dec(options.bill.total),
      remainingAmount: dec(options.bill.remaining),
      discounts: [],
    });
    const billDiscountFindMany = jest.fn().mockResolvedValue([]);
    const tx = {
      billItem: { findMany: billItemFindMany, updateMany: billItemUpdateMany },
      bill: { findUniqueOrThrow: billFindUniqueOrThrow, update: billUpdate },
      billDiscount: { findMany: billDiscountFindMany },
    } as unknown as Prisma.TransactionClient;

    return {
      tx,
      billItemUpdateMany,
      billItemFindMany,
      billUpdate,
      billFindUniqueOrThrow,
      billDiscountFindMany,
    };
  };

  const context = (overrides: Partial<BillContext> = {}): BillContext => ({
    id: 'bill-1',
    status: BillStatus.OPEN,
    tipAmount: dec(0),
    totalAmount: dec(6100),
    remainingAmount: dec(6100),
    activeChargeStatus: null,
    hasActiveDiscounts: false,
    hasActiveSplit: false,
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('voids only the open lines of the given items and lowers total and remaining', async () => {
    const { tx, billItemUpdateMany, billUpdate } = arrange({
      bill: { total: 6100, remaining: 6100 },
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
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

  it('hands the lines as they will be after the void to the discount refresh', async () => {
    const { tx } = arrange({
      bill: { total: 6100, remaining: 6100 },
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

    const preloaded = refreshBillDiscountsMock.mock.calls[0][2].preloaded;

    expect(
      preloaded.items.map((item: BillLineRow) => [item.id, item.status]),
    ).toEqual([
      ['l1', BillItemStatus.OPEN],
      ['l2', BillItemStatus.VOID],
    ]);
    expect(preloaded.active).toEqual([]);
  });

  it('keeps the tip and the discounts in the recomputed total', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9500, remaining: 9500, tip: 500 },
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 6000)],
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
      lines: [line('l1', 'item-1', 3000)],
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
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 6000)],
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
        lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
      });

      await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

      expect(billUpdate).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: expect.objectContaining({ totalAmount: dec(3000), status }),
      });
    },
  );

  it('reconciles the bill split after rewriting the amounts when the split state is unknown', async () => {
    const { tx } = arrange({
      bill: { total: 6100, remaining: 6100 },
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-2']);

    expect(reconcileBillSplit).toHaveBeenCalledWith(tx, 'bill-1');
  });

  it('refuses with REFUND_REQUIRED and writes nothing to the bill when the payments exceed the new total', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9000, remaining: 0 },
      lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 6000)],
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
    const { tx, billItemUpdateMany, billFindUniqueOrThrow } = arrange({
      bill: { total: 9000, remaining: 9000 },
      lines: [line('l1', 'item-1', 3000, { refundedQuantity: 1 })],
    });

    const error = await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect(
      ((error as ConflictException).getResponse() as { code: string }).code,
    ).toBe('ORDER_HAS_REFUNDED_ITEMS');
    expect(billItemUpdateMany).not.toHaveBeenCalled();
    expect(billFindUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('ignores refunds on lines of other orders', async () => {
    const { tx, billUpdate } = arrange({
      bill: { total: 9000, remaining: 9000 },
      lines: [
        line('l1', 'item-1', 3000),
        line('l2', 'item-2', 6000, { refundedQuantity: 1 }),
      ],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']);

    expect(billUpdate).toHaveBeenCalled();
  });

  it('skips the line update when nothing open is left to void', async () => {
    const { tx, billItemUpdateMany } = arrange({
      bill: { total: 3100, remaining: 3100 },
      lines: [
        line('l1', 'item-1', 3000, { status: BillItemStatus.VOID }),
        line('l2', 'item-2', 3000),
      ],
    });

    await voidOrderItemsFromBill(tx, 'bill-1', ['item-1']);

    expect(billItemUpdateMany).not.toHaveBeenCalled();
  });

  describe('with the lines and the locked bill already read', () => {
    it('reads neither the lines nor the bill again and skips the split lookup when there is no split', async () => {
      const {
        tx,
        billItemFindMany,
        billFindUniqueOrThrow,
        billDiscountFindMany,
        billUpdate,
      } = arrange({
        bill: { total: 0, remaining: 0 },
        lines: [],
      });

      await voidOrderItemsFromBill(tx, 'bill-1', ['item-2'], {
        bill: context(),
        lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
      });

      expect(billItemFindMany).not.toHaveBeenCalled();
      expect(billFindUniqueOrThrow).not.toHaveBeenCalled();
      expect(billDiscountFindMany).not.toHaveBeenCalled();
      expect(reconcileBillSplit).not.toHaveBeenCalled();
      expect(billUpdate).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: expect.objectContaining({
          totalAmount: dec(3000),
          remainingAmount: dec(3000),
        }),
      });
    });

    it('loads the active discounts only when the bill has some and reconciles an active split', async () => {
      const { tx, billDiscountFindMany } = arrange({
        bill: { total: 0, remaining: 0 },
        lines: [],
      });

      billDiscountFindMany.mockResolvedValue([{ id: 'd1' }]);

      await voidOrderItemsFromBill(tx, 'bill-1', ['item-2'], {
        bill: context({ hasActiveDiscounts: true, hasActiveSplit: true }),
        lines: [line('l1', 'item-1', 3000), line('l2', 'item-2', 3000)],
      });

      expect(billDiscountFindMany).toHaveBeenCalledTimes(1);
      expect(
        refreshBillDiscountsMock.mock.calls[0][2].preloaded.active,
      ).toEqual([{ id: 'd1' }]);
      expect(reconcileBillSplit).toHaveBeenCalledWith(tx, 'bill-1');
    });
  });
});
