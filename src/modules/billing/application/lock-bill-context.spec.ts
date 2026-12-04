import { type ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, Prisma, TerminalChargeStatus } from '@prisma/client';
import { assertNoActiveCharge, lockBillContext } from './lock-bill-context';

describe('lockBillContext', () => {
  const row = {
    id: 'bill-1',
    status: BillStatus.PARTIALLY_PAID,
    tipAmount: '500.00',
    totalAmount: '11500.00',
    remainingAmount: '9000.00',
    activeChargeStatus: null,
    hasActiveDiscounts: true,
    hasActiveSplit: false,
  };

  it('locks the bill row with FOR NO KEY UPDATE and reads everything the cancel path needs in one query', async () => {
    const queryRaw = jest.fn().mockResolvedValue([row]);
    const tx = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;

    const bill = await lockBillContext(tx, 'bill-1');

    expect(queryRaw).toHaveBeenCalledTimes(1);

    const { sql, values } = queryRaw.mock.calls[0][0] as Prisma.Sql;

    expect(sql).toContain('FOR NO KEY UPDATE');
    expect(sql).toContain('terminal_charges');
    expect(sql).toContain('bill_discounts');
    expect(sql).toContain('bill_splits');
    expect(values).toEqual(
      expect.arrayContaining([
        ['PENDING', 'SENT', 'UNKNOWN'],
        ['OPEN', 'PARTIALLY_PAID'],
        'bill-1',
      ]),
    );
    expect(bill).toEqual({
      id: 'bill-1',
      status: BillStatus.PARTIALLY_PAID,
      tipAmount: new Prisma.Decimal(500),
      totalAmount: new Prisma.Decimal(11500),
      remainingAmount: new Prisma.Decimal(9000),
      activeChargeStatus: null,
      hasActiveDiscounts: true,
      hasActiveSplit: false,
    });
  });

  it('throws NotFoundException when the bill does not exist', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as unknown as Prisma.TransactionClient;

    await expect(lockBillContext(tx, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('assertNoActiveCharge', () => {
  const context = (activeChargeStatus: TerminalChargeStatus | null) => ({
    id: 'bill-1',
    status: BillStatus.OPEN,
    tipAmount: new Prisma.Decimal(0),
    totalAmount: new Prisma.Decimal(0),
    remainingAmount: new Prisma.Decimal(0),
    activeChargeStatus,
    hasActiveDiscounts: false,
    hasActiveSplit: false,
  });

  const refusal = (bill: ReturnType<typeof context>) => {
    try {
      assertNoActiveCharge(bill);
    } catch (error) {
      return (error as ConflictException).getResponse() as {
        code: string;
        message: string;
      };
    }

    return null;
  };

  it('lets a bill without an active terminal charge through', () => {
    expect(refusal(context(null))).toBeNull();
  });

  it.each([TerminalChargeStatus.PENDING, TerminalChargeStatus.SENT])(
    'refuses with BILL_HAS_ACTIVE_CHARGE while a %s charge is in flight',
    (status) => {
      const body = refusal(context(status));

      expect(body?.code).toBe('BILL_HAS_ACTIVE_CHARGE');
      expect(body?.message).toContain('en curso');
    },
  );

  it('asks to resolve an UNKNOWN charge instead of waiting', () => {
    const body = refusal(context(TerminalChargeStatus.UNKNOWN));

    expect(body?.code).toBe('BILL_HAS_ACTIVE_CHARGE');
    expect(body?.message).toContain('sin confirmar');
  });
});
