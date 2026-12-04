import { ConflictException } from '@nestjs/common';
import {
  PaymentAttemptStatus,
  Prisma,
  type TerminalChargeStatus,
} from '@prisma/client';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';
import { MERCADOPAGO_PROVIDER_NAME } from '../domain/mercado-pago-status';
import { activeChargeConflict } from './assert-no-active-terminal-charge';
import { PAYMENT_IN_REVIEW_BODY } from './require-settled-charge';

export type PaymentGuards = {
  activeChargeStatus: TerminalChargeStatus | null;
  paymentInReview: boolean;
  idempotentPaymentExists: boolean;
};

export async function readPaymentGuards(
  tx: Prisma.TransactionClient,
  billId: string,
  idempotentPayment: { provider: string; providerReference: string } | null,
): Promise<PaymentGuards> {
  const [row] = await tx.$queryRaw<PaymentGuards[]>(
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
        ) AS "idempotentPaymentExists"
    `,
  );

  return (
    row ?? {
      activeChargeStatus: null,
      paymentInReview: false,
      idempotentPaymentExists: false,
    }
  );
}

export function assertNoPaymentBlockers(guards: PaymentGuards): void {
  if (guards.paymentInReview) {
    throw new ConflictException(PAYMENT_IN_REVIEW_BODY);
  }

  if (guards.activeChargeStatus) {
    throw activeChargeConflict(guards.activeChargeStatus);
  }
}
