import { ConflictException } from '@nestjs/common';
import { BranchRoleStatus, Prisma, Role } from '@prisma/client';

const CASH_SESSION_OPENER_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
];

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

export async function cashSessionRequiredError(
  tx: Prisma.TransactionClient,
  branchId: string,
  staffUserId: string,
): Promise<ConflictException> {
  const opener = await tx.staffUserBranchRole.findFirst({
    where: {
      staffUserId,
      branchId,
      status: BranchRoleStatus.ACTIVE,
      role: { in: CASH_SESSION_OPENER_ROLES },
    },
    select: { id: true },
  });

  return opener
    ? new ConflictException({
        message: 'Debes abrir tu caja antes de cobrar en efectivo.',
        code: 'CASH_SESSION_REQUIRED',
      })
    : new ConflictException({
        message:
          'Solo caja, supervisor o administrador pueden abrir caja. Cobra con otro medio de pago.',
        code: 'CASH_SESSION_ROLE_CANNOT_OPEN',
      });
}
