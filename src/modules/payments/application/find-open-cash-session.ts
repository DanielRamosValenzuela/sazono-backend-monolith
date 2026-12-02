import { Prisma } from '@prisma/client';

export async function findOpenCashSessionId(
  tx: Prisma.TransactionClient,
  branchId: string,
  staffUserId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`
      SELECT id::text AS id
      FROM cash_sessions
      WHERE branch_id = ${branchId}::uuid
        AND cashier_staff_user_id = ${staffUserId}::uuid
        AND status = 'OPEN'
      FOR SHARE
    `,
  );

  return rows[0]?.id ?? null;
}

export type CashSessionContext = {
  branchId: string;
  requireOpenCashSession: boolean;
  cashSessionId: string | null;
};

export async function findCashSessionContext(
  tx: Prisma.TransactionClient,
  billId: string,
  staffUserId: string,
): Promise<CashSessionContext | null> {
  const rows = await tx.$queryRaw<CashSessionContext[]>(
    Prisma.sql`
      SELECT
        b.branch_id::text AS "branchId",
        COALESCE(bs.require_open_cash_session, false) AS "requireOpenCashSession",
        (
          SELECT cs.id::text
          FROM cash_sessions cs
          WHERE cs.branch_id = b.branch_id
            AND cs.cashier_staff_user_id = ${staffUserId}::uuid
            AND cs.status = 'OPEN'
          LIMIT 1
          FOR SHARE
        ) AS "cashSessionId"
      FROM bills b
      LEFT JOIN branch_settings bs ON bs.branch_id = b.branch_id
      WHERE b.id = ${billId}::uuid
    `,
  );

  return rows[0] ?? null;
}
