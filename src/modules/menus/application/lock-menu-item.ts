import { Prisma } from '@prisma/client';

export async function lockMenuItem(
  tx: Prisma.TransactionClient,
  menuItemId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id::text AS id FROM menu_items WHERE id = ${menuItemId}::uuid FOR UPDATE`,
  );

  return rows.length > 0;
}
