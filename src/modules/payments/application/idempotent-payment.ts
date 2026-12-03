import { ConflictException } from '@nestjs/common';
import type { Payment, Prisma } from '@prisma/client';
import type { BillAfterPayment } from './apply-payment-to-bill';

export const PAYMENT_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export const IDEMPOTENT_REPLAY_FAILURE_REASON =
  'Solicitud repetida con la misma Idempotency-Key.';

export function buildIdempotentPaymentReference(
  billId: string,
  idempotencyKey: string,
): string {
  return `manual-idem-${billId}-${idempotencyKey}`;
}

export type IdempotentPaymentLookup = {
  billId: string;
  idempotencyKey: string;
  provider: string;
  paidAmount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  staffUserId: string;
};

export type IdempotentPaymentHit = {
  payment: Payment;
  bill: BillAfterPayment;
};

export async function findIdempotentPayment(
  client: Pick<Prisma.TransactionClient, 'payment' | 'bill'>,
  input: IdempotentPaymentLookup,
): Promise<IdempotentPaymentHit | null> {
  const payment = await client.payment.findUnique({
    where: {
      provider_providerReference: {
        provider: input.provider,
        providerReference: buildIdempotentPaymentReference(
          input.billId,
          input.idempotencyKey,
        ),
      },
    },
  });

  if (!payment) {
    return null;
  }

  if (
    payment.billId !== input.billId ||
    payment.staffUserId !== input.staffUserId ||
    !payment.amount.equals(input.paidAmount) ||
    !payment.tipAmount.equals(input.tipAmount)
  ) {
    throw new ConflictException({
      message:
        'La Idempotency-Key ya se usó con un pago distinto. Genera una nueva clave para este cobro.',
      code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED',
    });
  }

  const bill = await client.bill.findUniqueOrThrow({
    where: { id: input.billId },
  });

  return {
    payment,
    bill: {
      billId: bill.id,
      status: bill.status,
      subtotalAmount: bill.subtotalAmount,
      discountAmount: bill.discountAmount,
      tipAmount: bill.tipAmount,
      totalAmount: bill.totalAmount,
      remainingAmount: bill.remainingAmount,
    },
  };
}
