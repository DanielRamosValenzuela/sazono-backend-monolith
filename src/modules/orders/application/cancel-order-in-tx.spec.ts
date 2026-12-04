import { ConflictException } from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  PaymentPolicy,
  Prisma,
} from '@prisma/client';
import type { BillContext } from '../../billing/application/lock-bill-context';
import { voidStationTicketPrint } from '../../printing/application/void-station-ticket-print';
import {
  type CancellableOrder,
  cancelOrderInTx,
  cancelOrdersInTx,
} from './cancel-order-in-tx';
import { voidOrderItemsFromBill } from './void-order-items-from-bill';

const lockBillContextMock = jest.fn();

jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (...args: unknown[]): unknown =>
    lockBillContextMock(...args),
}));
jest.mock('../../printing/application/void-station-ticket-print', () => ({
  voidStationTicketPrint: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./void-order-items-from-bill', () => ({
  ...jest.requireActual('./void-order-items-from-bill'),
  voidOrderItemsFromBill: jest.fn().mockResolvedValue({}),
}));

const dec = (value: number) => new Prisma.Decimal(value);

const bill: BillContext = {
  id: 'bill-1',
  status: BillStatus.OPEN,
  tipAmount: dec(0),
  totalAmount: dec(12000),
  remainingAmount: dec(12000),
  activeChargeStatus: null,
  hasActiveDiscounts: false,
  hasActiveSplit: false,
};

const orderOf = (
  id: string,
  paymentPolicy: PaymentPolicy = PaymentPolicy.POSTPAID,
): CancellableOrder => ({
  id,
  billId: 'bill-1',
  paymentPolicy,
  orderItems: [{ id: `${id}-i1` }, { id: `${id}-i2` }],
});

const lineOf = (
  orderItemId: string,
  overrides: Partial<{
    quantity: number;
    refundedQuantity: number;
    status: BillItemStatus;
  }> = {},
) => ({
  id: `${orderItemId}-line`,
  orderItemId,
  status: BillItemStatus.OPEN,
  quantity: 1,
  refundedQuantity: 0,
  totalPrice: dec(2000),
  discountAmount: dec(0),
  ...overrides,
});

describe('cancelOrdersInTx', () => {
  const tx = {
    billItem: { findMany: jest.fn() },
    order: { updateMany: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const client = tx as unknown as Prisma.TransactionClient;

  const linesOf = (ids: string[]) =>
    ids.flatMap((id) => [lineOf(`${id}-i1`), lineOf(`${id}-i2`)]);

  const statements = () =>
    tx.billItem.findMany.mock.calls.length +
    tx.order.updateMany.mock.calls.length +
    tx.$executeRaw.mock.calls.length +
    jest.mocked(voidOrderItemsFromBill).mock.calls.length +
    jest.mocked(voidStationTicketPrint).mock.calls.length;

  beforeEach(() => {
    jest.clearAllMocks();
    tx.order.updateMany.mockImplementation(
      (args: { where: { id: { in: string[] } } }) =>
        Promise.resolve({ count: args.where.id.in.length }),
    );
    tx.$executeRaw.mockResolvedValue(3);
  });

  it('does nothing for an empty list', async () => {
    await cancelOrdersInTx(client, bill, [], null, null);

    expect(tx.billItem.findMany).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('claims, voids, silences the printers and cancels the kitchen rows of all the orders at once', async () => {
    const ids = ['o1', 'o2', 'o3', 'o4'];
    tx.billItem.findMany.mockResolvedValue(linesOf(ids));

    await cancelOrdersInTx(
      client,
      bill,
      ids.map((id) => orderOf(id)),
      'Mesa cerrada',
      'staff-1',
    );

    expect(tx.billItem.findMany).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ids }, status: { in: expect.any(Array) } },
      data: { status: 'CANCELLED', notes: 'Mesa cerrada' },
    });
    expect(voidOrderItemsFromBill).toHaveBeenCalledTimes(1);
    expect(voidOrderItemsFromBill).toHaveBeenCalledWith(
      client,
      'bill-1',
      ids.flatMap((id) => [`${id}-i1`, `${id}-i2`]),
      { bill, lines: linesOf(ids) },
    );
    expect(voidStationTicketPrint).toHaveBeenCalledTimes(1);
    expect(voidStationTicketPrint).toHaveBeenCalledWith(
      client,
      { orderIds: ids },
      { reason: 'Mesa cerrada', actorStaffUserId: 'staff-1' },
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('issues the same number of statements for one order and for six', async () => {
    tx.billItem.findMany.mockResolvedValue(linesOf(['o1']));
    await cancelOrdersInTx(client, bill, [orderOf('o1')], null, null);
    const single = statements();

    jest.clearAllMocks();
    const ids = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'];
    tx.billItem.findMany.mockResolvedValue(linesOf(ids));
    await cancelOrdersInTx(
      client,
      bill,
      ids.map((id) => orderOf(id)),
      null,
      null,
    );

    expect(statements()).toBe(single);
  });

  it('leaves the notes alone when there is no reason', async () => {
    tx.billItem.findMany.mockResolvedValue(linesOf(['o1']));

    await cancelOrdersInTx(client, bill, [orderOf('o1')], null, null);

    expect(tx.order.updateMany.mock.calls[0][0].data).toEqual({
      status: 'CANCELLED',
    });
  });

  it('skips the bill for the orders that were fully refunded and voids the rest', async () => {
    tx.billItem.findMany.mockResolvedValue([
      lineOf('o1-i1', { refundedQuantity: 1 }),
      lineOf('o1-i2', { refundedQuantity: 1 }),
      ...linesOf(['o2']),
    ]);

    await cancelOrdersInTx(
      client,
      bill,
      [orderOf('o1', PaymentPolicy.PREPAID), orderOf('o2')],
      null,
      null,
    );

    expect(tx.order.updateMany.mock.calls[0][0].where.id.in).toEqual([
      'o1',
      'o2',
    ]);
    expect(jest.mocked(voidOrderItemsFromBill).mock.calls[0][2]).toEqual([
      'o2-i1',
      'o2-i2',
    ]);
  });

  it('does not touch the bill when every order was already refunded', async () => {
    tx.billItem.findMany.mockResolvedValue([
      lineOf('o1-i1', { refundedQuantity: 1 }),
      lineOf('o1-i2', { refundedQuantity: 1 }),
    ]);

    await cancelOrdersInTx(
      client,
      bill,
      [orderOf('o1', PaymentPolicy.PREPAID)],
      null,
      null,
    );

    expect(voidOrderItemsFromBill).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('refuses everything with REFUND_REQUIRED when one paid order was not refunded', async () => {
    tx.billItem.findMany.mockResolvedValue(linesOf(['o1', 'o2', 'o3']));

    const error = await cancelOrdersInTx(
      client,
      bill,
      [orderOf('o1'), orderOf('o2', PaymentPolicy.PREPAID), orderOf('o3')],
      null,
      null,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'REFUND_REQUIRED',
      billId: 'bill-1',
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('refuses everything with ORDER_HAS_REFUNDED_ITEMS when one order was refunded only in part', async () => {
    tx.billItem.findMany.mockResolvedValue([
      ...linesOf(['o1']),
      lineOf('o2-i1', { refundedQuantity: 1 }),
      lineOf('o2-i2'),
    ]);

    const error = await cancelOrdersInTx(
      client,
      bill,
      [orderOf('o1'), orderOf('o2')],
      null,
      null,
    ).catch((caught: unknown) => caught);

    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_HAS_REFUNDED_ITEMS',
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('answers 409 and writes nothing else when any order left the cancellable states', async () => {
    tx.billItem.findMany.mockResolvedValue(linesOf(['o1', 'o2']));
    tx.order.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      cancelOrdersInTx(
        client,
        bill,
        [orderOf('o1'), orderOf('o2')],
        null,
        null,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(voidOrderItemsFromBill).not.toHaveBeenCalled();
    expect(voidStationTicketPrint).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('refuses orders that belong to another bill', async () => {
    await expect(
      cancelOrdersInTx(
        client,
        bill,
        [{ ...orderOf('o1'), billId: 'bill-2' }],
        null,
        null,
      ),
    ).rejects.toThrow('deben pertenecer a la cuenta');
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });
});

describe('cancelOrderInTx', () => {
  const tx = {
    billItem: { findMany: jest.fn().mockResolvedValue([]) },
    order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $executeRaw: jest.fn().mockResolvedValue(3),
  } as unknown as Prisma.TransactionClient;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('locks the bill first and refuses while a terminal charge is active', async () => {
    lockBillContextMock.mockResolvedValue({
      ...bill,
      activeChargeStatus: 'UNKNOWN',
    });

    await expect(
      cancelOrderInTx(tx, orderOf('o1'), null, null),
    ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });
    expect(lockBillContextMock).toHaveBeenCalledWith(tx, 'bill-1');
    expect(
      (tx as unknown as { order: { updateMany: jest.Mock } }).order.updateMany,
    ).not.toHaveBeenCalled();
  });
});
