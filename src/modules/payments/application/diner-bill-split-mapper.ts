import {
  BillSplitParticipantStatus,
  BillStatus,
  type BillSplitMode,
  type BillSplitStatus,
  type Prisma,
} from '@prisma/client';
import type {
  ActiveBillSplitSummaryResponseDto,
  DinerBillSplitResponseDto,
} from '../presentation/http/dto/diner-split.dto';
import {
  ACTIVE_SPLIT_STATUSES,
  PAYABLE_PARTICIPANT_STATUSES,
} from './reconcile-bill-split';

export const SPLITTABLE_BILL_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

export const DINER_BILL_SPLIT_SELECT = {
  id: true,
  billId: true,
  splitMode: true,
  status: true,
  createdBySource: true,
  participants: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    select: {
      id: true,
      participantToken: true,
      displayName: true,
      allocatedAmount: true,
      paidAmount: true,
      status: true,
      items: {
        orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
        select: {
          billItemId: true,
          quantity: true,
          amount: true,
          billItem: { select: { description: true } },
        },
      },
    },
  },
} satisfies Prisma.BillSplitSelect;

export type DinerBillSplitRecord = Prisma.BillSplitGetPayload<{
  select: typeof DINER_BILL_SPLIT_SELECT;
}>;

export const ACTIVE_SPLIT_SUMMARY_RELATION = {
  where: { status: { in: ACTIVE_SPLIT_STATUSES } },
  take: 1,
  orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
  select: {
    id: true,
    status: true,
    splitMode: true,
    createdBySource: true,
    participants: { select: { status: true } },
  },
} satisfies Prisma.Bill$billSplitsArgs;

export type ActiveSplitSummaryRecord = {
  id: string;
  status: BillSplitStatus;
  splitMode: BillSplitMode;
  createdBySource: string;
  participants: Array<{ status: BillSplitParticipantStatus }>;
};

export const mapDinerBillSplit = (
  split: DinerBillSplitRecord,
  billRemainingAmount: Prisma.Decimal,
): DinerBillSplitResponseDto => ({
  billSplitId: split.id,
  billId: split.billId,
  splitMode: split.splitMode,
  status: split.status,
  createdBySource: split.createdBySource,
  billRemainingAmount: billRemainingAmount.toString(),
  participants: split.participants.map((participant) => ({
    participantId: participant.id,
    participantToken: PAYABLE_PARTICIPANT_STATUSES.includes(participant.status)
      ? participant.participantToken
      : null,
    displayName: participant.displayName,
    allocatedAmount: participant.allocatedAmount.toString(),
    paidAmount: participant.paidAmount.toString(),
    status: participant.status,
    items: participant.items.map((item) => ({
      billItemId: item.billItemId,
      description: item.billItem.description,
      quantity: item.quantity,
      amount: item.amount.toString(),
    })),
  })),
});

export const mapBillSplitSummary = (bill: {
  status: BillStatus;
  billSplits?: ActiveSplitSummaryRecord[];
}): ActiveBillSplitSummaryResponseDto | null => {
  const split = bill.billSplits?.[0];

  if (!split || !SPLITTABLE_BILL_STATUSES.includes(bill.status)) {
    return null;
  }

  return {
    billSplitId: split.id,
    status: split.status,
    splitMode: split.splitMode,
    createdBySource: split.createdBySource,
    participantCount: split.participants.length,
    paidCount: split.participants.filter(
      (participant) => participant.status === BillSplitParticipantStatus.PAID,
    ).length,
  };
};
