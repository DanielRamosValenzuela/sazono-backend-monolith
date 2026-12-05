import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { lockAndReadBill, lockBill } from './lock-bill';

describe('lockBill', () => {
  it('takes FOR NO KEY UPDATE so FK inserts into the bill do not deadlock with it', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const tx = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;

    await lockBill(tx, 'bill-1');

    expect(queryRaw.mock.calls[0][0].sql).toContain('FOR NO KEY UPDATE');
  });
});

describe('lockAndReadBill', () => {
  it('locks the bill row and returns its money columns as decimals in one query', async () => {
    const queryRaw = jest.fn().mockResolvedValue([
      {
        id: 'bill-1',
        tableSessionId: 'session-1',
        subtotalAmount: '12000.00',
        discountAmount: '1000.00',
        tipAmount: '500.00',
        totalAmount: '11500.00',
        remainingAmount: '9000.00',
        hasActiveDiscounts: true,
      },
    ]);
    const tx = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;

    const bill = await lockAndReadBill(tx, 'bill-1');

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw.mock.calls[0][0].sql).toContain('FOR NO KEY UPDATE');
    expect(bill.id).toBe('bill-1');
    expect(bill.tableSessionId).toBe('session-1');
    expect(bill.subtotalAmount).toEqual(new Prisma.Decimal(12000));
    expect(bill.discountAmount).toEqual(new Prisma.Decimal(1000));
    expect(bill.tipAmount).toEqual(new Prisma.Decimal(500));
    expect(bill.totalAmount).toEqual(new Prisma.Decimal(11500));
    expect(bill.remainingAmount).toEqual(new Prisma.Decimal(9000));
    expect(bill.hasActiveDiscounts).toBe(true);
  });

  it('throws NotFoundException when the bill does not exist', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as unknown as Prisma.TransactionClient;

    const error: unknown = await lockAndReadBill(tx, 'missing').catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: 'BILL_NOT_FOUND',
    });
  });
});
