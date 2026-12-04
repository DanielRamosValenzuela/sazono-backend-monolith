import { ConflictException } from '@nestjs/common';
import {
  type BillSplitParticipantStatus,
  PaymentAttemptStatus,
  Prisma,
  type TerminalChargeStatus,
} from '@prisma/client';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';
import { MERCADOPAGO_PROVIDER_NAME } from '../domain/mercado-pago-status';
import { activeChargeConflict } from './assert-no-active-terminal-charge';
import { PAYMENT_IN_REVIEW_BODY } from './require-settled-charge';

export type PaymentGuardsOptions = {
  idempotentPayment?: { provider: string; providerReference: string };
  participantId?: string;
  inFlight?: { orderId?: string; participantId?: string; since: Date };
};

export type GuardedParticipant = {
  status: BillSplitParticipantStatus;
  allocatedAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
};

export type PaymentGuards = {
  activeChargeStatus: TerminalChargeStatus | null;
  paymentInReview: boolean;
  idempotentPaymentExists: boolean;
  participant: GuardedParticipant | null;
  inFlightAttempt: boolean;
};

type PaymentGuardsRow = {
  activeChargeStatus: TerminalChargeStatus | null;
  paymentInReview: boolean;
  idempotentPaymentExists: boolean;
  participant: {
    status: BillSplitParticipantStatus;
    allocatedAmount: string;
    paidAmount: string;
  } | null;
  inFlightAttempt: boolean;
};

export async function readPaymentGuards(
  tx: Prisma.TransactionClient,
  billId: string,
  options: PaymentGuardsOptions = {},
): Promise<PaymentGuards> {
  const { idempotentPayment, participantId, inFlight } = options;
  const [row] = await tx.$queryRaw<PaymentGuardsRow[]>(
    Prisma.sql`
      SELECT
        (
          SELECT tc.status::text
          FROM terminal_charges tc
          WHERE tc.bill_id = ${billId}::uuid
            AND tc.status::text IN (${Prisma.join(ACTIVE_CHARGE_STATUSES)})
          LIMIT 1
        ) AS "activeChargeStatus",
        EXISTS (
          SELECT 1
          FROM payment_attempts pa
          WHERE pa.bill_id = ${billId}::uuid
            AND pa.provider = ${MERCADOPAGO_PROVIDER_NAME}
            AND pa.status::text = ${PaymentAttemptStatus.PENDING}
            AND (pa.provider_reference LIKE 'ORD%' OR pa.provider_reference IS NULL)
        ) AS "paymentInReview",
        EXISTS (
          SELECT 1
          FROM payments p
          WHERE p.provider = ${idempotentPayment?.provider ?? null}
            AND p.provider_reference = ${idempotentPayment?.providerReference ?? null}
        ) AS "idempotentPaymentExists",
        (
          SELECT json_build_object(
            'status', sp.status::text,
            'allocatedAmount', sp.allocated_amount::text,
            'paidAmount', sp.paid_amount::text
          )
          FROM bill_split_participants sp
          WHERE sp.id = ${participantId ?? null}::uuid
        ) AS "participant",
        EXISTS (
          SELECT 1
          FROM payment_attempts fa
          WHERE ${inFlight ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
            AND fa.status::text = ${PaymentAttemptStatus.PENDING}
            AND fa.provider_reference IS NULL
            AND fa.created_at >= ${inFlight?.since ?? new Date(0)}
            AND (
              fa.order_id = ${inFlight?.orderId ?? null}::uuid
              OR fa.bill_split_participant_id = ${inFlight?.participantId ?? null}::uuid
            )
        ) AS "inFlightAttempt"
    `,
  );

  return {
    activeChargeStatus: row?.activeChargeStatus ?? null,
    paymentInReview: row?.paymentInReview ?? false,
    idempotentPaymentExists: row?.idempotentPaymentExists ?? false,
    participant: row?.participant
      ? {
          status: row.participant.status,
          allocatedAmount: new Prisma.Decimal(row.participant.allocatedAmount),
          paidAmount: new Prisma.Decimal(row.participant.paidAmount),
        }
      : null,
    inFlightAttempt: row?.inFlightAttempt ?? false,
  };
}

export function assertNoActiveCharge(guards: PaymentGuards): void {
  if (guards.activeChargeStatus) {
    throw activeChargeConflict(guards.activeChargeStatus);
  }
}

export function assertNoPaymentBlockers(guards: PaymentGuards): void {
  if (guards.paymentInReview) {
    throw new ConflictException(PAYMENT_IN_REVIEW_BODY);
  }

  assertNoActiveCharge(guards);
}
