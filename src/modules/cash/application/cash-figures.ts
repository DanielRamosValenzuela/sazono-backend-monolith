import { PaymentMethod, PaymentStatus, type Prisma } from '@prisma/client';
import { readQueries } from '../../../common/prisma/read-queries';
import {
  computeSessionFigures,
  type CashSessionFigures,
} from '../domain/cash-expected';

type FiguresClient = Pick<Prisma.TransactionClient, 'payment' | 'cashMovement'>;

export async function loadSessionFigures(
  client: FiguresClient,
  sessionId: string,
  openingFloat: Prisma.Decimal,
  concurrent = false,
): Promise<CashSessionFigures> {
  const readSales = () =>
    client.payment.aggregate({
      where: {
        cashSessionId: sessionId,
        method: PaymentMethod.CASH,
        status: PaymentStatus.PAID,
      },
      _sum: { amount: true },
    });
  const readMovements = () =>
    client.cashMovement.groupBy({
      by: ['type'],
      where: { cashSessionId: sessionId },
      _sum: { amount: true },
    });
  const [sales, movements] = await readQueries(concurrent, [
    readSales,
    readMovements,
  ]);

  return computeSessionFigures(
    openingFloat,
    sales._sum.amount ?? 0,
    movements.map((row) => ({
      type: row.type,
      amount: row._sum.amount ?? 0,
    })),
  );
}

export async function loadSessionsFigures(
  client: FiguresClient,
  sessions: Array<{ id: string; openingFloat: Prisma.Decimal }>,
): Promise<Map<string, CashSessionFigures>> {
  const ids = sessions.map((session) => session.id);
  const [sales, movements] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          client.payment.groupBy({
            by: ['cashSessionId'],
            where: {
              cashSessionId: { in: ids },
              method: PaymentMethod.CASH,
              status: PaymentStatus.PAID,
            },
            _sum: { amount: true },
          }),
          client.cashMovement.groupBy({
            by: ['cashSessionId', 'type'],
            where: { cashSessionId: { in: ids } },
            _sum: { amount: true },
          }),
        ]);
  const salesBySession = new Map(
    sales.map((row) => [row.cashSessionId, row._sum.amount ?? 0]),
  );
  const movementsBySession = new Map<
    string,
    Array<{ type: string; amount: Prisma.Decimal.Value }>
  >();

  for (const row of movements) {
    if (!row.cashSessionId) {
      continue;
    }
    const rows = movementsBySession.get(row.cashSessionId) ?? [];
    rows.push({ type: row.type, amount: row._sum.amount ?? 0 });
    movementsBySession.set(row.cashSessionId, rows);
  }

  return new Map(
    sessions.map((session) => [
      session.id,
      computeSessionFigures(
        session.openingFloat,
        salesBySession.get(session.id) ?? 0,
        movementsBySession.get(session.id) ?? [],
      ),
    ]),
  );
}
