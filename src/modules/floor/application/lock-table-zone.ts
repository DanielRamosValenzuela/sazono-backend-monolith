import { Prisma } from '@prisma/client';

export async function lockTableZone(
  tx: Prisma.TransactionClient,
  zoneId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id::text AS id FROM table_zones WHERE id = ${zoneId}::uuid FOR UPDATE`,
  );

  return rows.length > 0;
}
