import { Prisma } from '@prisma/client';
import { applyOrderChargeToBill } from './apply-order-charge-to-bill';

const lockAndReadBillMock = jest.fn();
const refreshBillDiscountsMock = jest.fn();

jest.mock('../../billing/application/lock-bill', () => ({
  lockAndReadBill: (...args: unknown[]) => lockAndReadBillMock(...args),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: (...args: unknown[]) =>
    refreshBillDiscountsMock(...args),
}));

function lockedBill(hasActiveDiscounts: boolean) {
  return {
    id: 'bill-1',
    tableSessionId: 'session-1',
    subtotalAmount: new Prisma.Decimal(0),
    discountAmount: new Prisma.Decimal(0),
    tipAmount: new Prisma.Decimal(0),
    totalAmount: new Prisma.Decimal(0),
    remainingAmount: new Prisma.Decimal(0),
    hasActiveDiscounts,
  };
}

function makeTx() {
  const billUpdate = jest.fn().mockResolvedValue({});
  const tx = {
    billItem: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    bill: { update: billUpdate },
    tableSession: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  } as unknown as Prisma.TransactionClient;

  return { tx, billUpdate };
}

const items = [
  {
    orderItemId: 'oi-1',
    name: 'Pisco Sour',
    price: new Prisma.Decimal(5900),
    quantity: 2,
  },
];

describe('applyOrderChargeToBill', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    refreshBillDiscountsMock.mockResolvedValue(new Prisma.Decimal(0));
  });

  it('skips the discount refresh when the bill has no active discount', async () => {
    lockAndReadBillMock.mockResolvedValue(lockedBill(false));
    const { tx, billUpdate } = makeTx();

    await applyOrderChargeToBill(tx, 'bill-1', items);

    expect(lockAndReadBillMock).toHaveBeenCalledWith(tx, 'bill-1');
    expect(refreshBillDiscountsMock).not.toHaveBeenCalled();
    expect(billUpdate.mock.calls[0][0].data).toMatchObject({
      subtotalAmount: new Prisma.Decimal(11800),
      discountAmount: new Prisma.Decimal(0),
      remainingAmount: new Prisma.Decimal(11800),
    });
  });

  it('recomputes the discounts when the bill has an active one', async () => {
    lockAndReadBillMock.mockResolvedValue(lockedBill(true));
    refreshBillDiscountsMock.mockResolvedValue(new Prisma.Decimal(1180));
    const { tx, billUpdate } = makeTx();

    await applyOrderChargeToBill(tx, 'bill-1', items);

    expect(refreshBillDiscountsMock).toHaveBeenCalledWith(tx, 'bill-1');
    expect(billUpdate.mock.calls[0][0].data).toMatchObject({
      discountAmount: new Prisma.Decimal(1180),
      remainingAmount: new Prisma.Decimal(10620),
    });
  });
});
