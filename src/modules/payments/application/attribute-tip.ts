import {
  BranchRoleStatus,
  type Prisma,
  Role,
  StaffUserStatus,
} from '@prisma/client';

export type TipAttributionContext = {
  assignedStaffUserId: string | null;
  openedByStaffUserId: string | null;
  firstOrderStaffUserId: string | null;
  zoneAttribution: boolean;
  zoneStaffUserIds: string[];
  activeWaiterIds: string[];
  agreement: {
    id: string;
    scope: string;
    members: Array<{ staffUserId: string; acceptedAt: Date | null }>;
  } | null;
};

export type TipAttribution = {
  tipStaffUserId: string | null;
  tipAgreementId: string | null;
};

export function chooseTipAttribution(
  context: TipAttributionContext,
): TipAttribution {
  const waiters = new Set(context.activeWaiterIds);
  let served =
    [
      context.assignedStaffUserId,
      context.openedByStaffUserId,
      context.firstOrderStaffUserId,
    ].find((id): id is string => id !== null && waiters.has(id)) ?? null;

  if (!served && context.zoneAttribution) {
    const inZone = context.zoneStaffUserIds.filter((id) => waiters.has(id));

    served = inZone.length === 1 ? inZone[0] : null;
  }

  const { agreement } = context;
  const pooled =
    agreement !== null &&
    (served === null ||
      (agreement.scope === 'ALL' &&
        agreement.members.some(
          (member) =>
            member.staffUserId === served && member.acceptedAt !== null,
        )));

  return {
    tipStaffUserId: served,
    tipAgreementId: pooled ? agreement.id : null,
  };
}

export async function attributeTip(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<TipAttribution> {
  await tx.$queryRaw`SELECT 1 FROM tip_agreements a JOIN bills b ON b.branch_id = a.branch_id WHERE b.id = ${billId}::uuid AND a.status = 'ACTIVE' FOR SHARE OF a`;

  const bill = await tx.bill.findUniqueOrThrow({
    where: { id: billId },
    select: {
      tableSession: {
        select: {
          assignedStaffUserId: true,
          openedByStaffUserId: true,
          table: {
            select: {
              zone: {
                select: { staffMembers: { select: { staffUserId: true } } },
              },
            },
          },
        },
      },
      orders: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 1,
        select: { createdByStaffUserId: true },
      },
      branch: {
        select: {
          settings: { select: { tipZoneAttribution: true } },
          staffUserRoles: {
            where: {
              role: Role.WAITER,
              status: BranchRoleStatus.ACTIVE,
              staffUser: { status: StaffUserStatus.ACTIVE },
            },
            select: { staffUserId: true },
          },
          tipAgreements: {
            where: { status: 'ACTIVE' },
            take: 1,
            select: {
              id: true,
              scope: true,
              members: { select: { staffUserId: true, acceptedAt: true } },
            },
          },
        },
      },
    },
  });
  const { tableSession, branch } = bill;

  return chooseTipAttribution({
    assignedStaffUserId: tableSession.assignedStaffUserId,
    openedByStaffUserId: tableSession.openedByStaffUserId,
    firstOrderStaffUserId: bill.orders[0]?.createdByStaffUserId ?? null,
    zoneAttribution: branch.settings?.tipZoneAttribution ?? false,
    zoneStaffUserIds:
      tableSession.table.zone?.staffMembers.map(
        (member) => member.staffUserId,
      ) ?? [],
    activeWaiterIds: branch.staffUserRoles.map((role) => role.staffUserId),
    agreement: branch.tipAgreements[0] ?? null,
  });
}
