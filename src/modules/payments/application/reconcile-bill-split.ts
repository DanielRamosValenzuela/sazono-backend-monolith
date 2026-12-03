import {
  BillSplitParticipantStatus,
  BillSplitStatus,
  Prisma,
} from '@prisma/client';

export const ACTIVE_SPLIT_STATUSES: BillSplitStatus[] = [
  BillSplitStatus.OPEN,
  BillSplitStatus.PARTIALLY_PAID,
];

export const PAYABLE_PARTICIPANT_STATUSES: BillSplitParticipantStatus[] = [
  BillSplitParticipantStatus.PENDING,
  BillSplitParticipantStatus.PARTIALLY_PAID,
  BillSplitParticipantStatus.FAILED,
];

export async function cancelUnpaidSplitShares(
  tx: Prisma.TransactionClient,
  splitId: string,
): Promise<void> {
  await tx.billSplit.update({
    where: { id: splitId },
    data: { status: BillSplitStatus.CANCELLED },
  });
  await tx.billSplitParticipant.updateMany({
    where: {
      billSplitId: splitId,
      status: { in: PAYABLE_PARTICIPANT_STATUSES },
    },
    data: { status: BillSplitParticipantStatus.CANCELLED },
  });
}

export async function reconcileBillSplit(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<boolean> {
  const split = await tx.billSplit.findFirst({
    where: { billId, status: { in: ACTIVE_SPLIT_STATUSES } },
    include: {
      participants: {
        select: { status: true, allocatedAmount: true, paidAmount: true },
      },
    },
  });

  if (!split) {
    return false;
  }

  const bill = await tx.bill.findUniqueOrThrow({
    where: { id: billId },
    select: { remainingAmount: true },
  });

  const payable = split.participants
    .filter((participant) =>
      PAYABLE_PARTICIPANT_STATUSES.includes(participant.status),
    )
    .reduce(
      (total, participant) =>
        total.add(participant.allocatedAmount.sub(participant.paidAmount)),
      new Prisma.Decimal(0),
    );

  if (payable.equals(bill.remainingAmount)) {
    return false;
  }

  await cancelUnpaidSplitShares(tx, split.id);

  return true;
}
