import { ConflictException } from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillSplitStatus,
  PaymentAttemptStatus,
  Prisma,
} from '@prisma/client';
import { PAYMENT_IN_PROGRESS_WINDOW_MS } from '../../billing/application/bill-discount-support';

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

export async function assertNoSplitPaymentInProgress(
  tx: Prisma.TransactionClient,
  participantIds: string[],
): Promise<void> {
  const payingNow = await tx.paymentAttempt.findFirst({
    where: {
      status: PaymentAttemptStatus.PENDING,
      billSplitParticipantId: { in: participantIds },
      providerReference: { not: null },
      createdAt: {
        gte: new Date(Date.now() - PAYMENT_IN_PROGRESS_WINDOW_MS),
      },
    },
    select: { id: true },
  });

  if (payingNow) {
    throw new ConflictException({
      message:
        'Un comensal está completando un pago en línea. Espera unos minutos y vuelve a intentar.',
      code: 'SPLIT_PAYMENT_PENDING',
    });
  }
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
