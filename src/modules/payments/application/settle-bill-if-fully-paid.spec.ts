import type { Prisma } from '@prisma/client';
import { enqueueBoletaForPaidBill } from '../../billing/application/enqueue-boleta';
import { settleBillIfFullyPaid } from './settle-bill-if-fully-paid';

jest.mock('../../billing/application/enqueue-boleta');

describe('settleBillIfFullyPaid', () => {
  it('delivers READY orders and closes the session in one statement before the boleta', async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const tx = {
      $executeRaw: executeRaw,
    } as unknown as Prisma.TransactionClient;

    await settleBillIfFullyPaid(tx, {
      id: 'bill-1',
      tableSessionId: 'session-1',
    });

    expect(executeRaw).toHaveBeenCalledTimes(1);
    const statement = executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(statement.sql).toContain('UPDATE order_items');
    expect(statement.sql).toContain('UPDATE orders');
    expect(statement.sql).toContain('UPDATE table_sessions');
    expect(statement.values).toEqual([
      'DELIVERED',
      'bill-1',
      'READY',
      'CANCELLED',
      'DELIVERED',
      'bill-1',
      'READY',
      'PAYMENT_COMPLETED',
      'session-1',
      'OPEN',
    ]);
    expect(enqueueBoletaForPaidBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(enqueueBoletaForPaidBill).mock.invocationCallOrder[0],
    );
  });

  it('only moves READY orders to DELIVERED and never touches cancelled items', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    const tx = {
      $executeRaw: executeRaw,
    } as unknown as Prisma.TransactionClient;

    await settleBillIfFullyPaid(tx, {
      id: 'bill-1',
      tableSessionId: 'session-1',
    });

    const sql = (executeRaw.mock.calls[0][0] as Prisma.Sql).sql;
    expect(sql).toContain('o.status = ?::"OrderStatus"');
    expect(sql).toContain('oi.status <> ?::"OrderItemStatus"');
    expect(sql).toContain('AND status = ?::"TableSessionStatus"');
  });
});
