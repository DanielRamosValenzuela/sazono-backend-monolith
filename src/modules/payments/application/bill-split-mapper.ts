import type {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  Prisma,
} from '@prisma/client';
import { IMPERSONATION_REDACTED } from '../../auth/application/impersonation';
import type { BillSplitResponseDto } from '../presentation/http/dto/payments.dto';

export type BillSplitWithParticipants = {
  id: string;
  billId: string;
  splitMode: BillSplitMode;
  status: BillSplitStatus;
  createdBySource: string;
  participants: Array<{
    id: string;
    participantToken: string;
    displayName: string | null;
    allocatedAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    status: BillSplitParticipantStatus;
  }>;
};

export const BILL_SPLIT_INCLUDE = {
  participants: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
} satisfies Prisma.BillSplitInclude;

export const hideParticipantTokens = (
  split: BillSplitResponseDto,
): BillSplitResponseDto => ({
  ...split,
  participants: split.participants.map((participant) => ({
    ...participant,
    participantToken: IMPERSONATION_REDACTED,
  })),
});

export const mapBillSplit = (
  split: BillSplitWithParticipants,
): BillSplitResponseDto => ({
  billSplitId: split.id,
  billId: split.billId,
  splitMode: split.splitMode,
  status: split.status,
  createdBySource: split.createdBySource,
  participants: split.participants.map((participant) => ({
    participantId: participant.id,
    participantToken: participant.participantToken,
    displayName: participant.displayName,
    allocatedAmount: participant.allocatedAmount.toString(),
    paidAmount: participant.paidAmount.toString(),
    status: participant.status,
  })),
});
