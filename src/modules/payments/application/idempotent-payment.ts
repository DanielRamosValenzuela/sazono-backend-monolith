import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Bill, Payment, Prisma } from '@prisma/client';
import type { BillAfterPayment } from './apply-payment-to-bill';

export const PAYMENT_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export function parsePaymentIdempotencyKey(
  raw: string | undefined,
): string | undefined {
  if (raw !== undefined && !PAYMENT_IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new BadRequestException({
      message:
        'Idempotency-Key debe tener entre 8 y 100 caracteres: letras, números, punto, guion, guion bajo o dos puntos.',
      code: 'PAYMENT_IDEMPOTENCY_KEY_INVALID',
    });
  }

  return raw;
}

export const PAYMENT_IDEMPOTENCY_KEY_REUSED_BODY = {
  message:
    'La Idempotency-Key ya se usó con un pago distinto. Genera una nueva clave para este cobro.',
  code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED',
};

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

export function toBillAfterPayment(
  bill: Pick<
    Bill,
    | 'id'
    | 'status'
    | 'subtotalAmount'
    | 'discountAmount'
    | 'tipAmount'
    | 'totalAmount'
    | 'remainingAmount'
  >,
): BillAfterPayment {
  return {
    billId: bill.id,
    status: bill.status,
    subtotalAmount: bill.subtotalAmount,
    discountAmount: bill.discountAmount,
    tipAmount: bill.tipAmount,
    totalAmount: bill.totalAmount,
    remainingAmount: bill.remainingAmount,
  };
}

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
    throw new ConflictException(PAYMENT_IDEMPOTENCY_KEY_REUSED_BODY);
  }

  const bill = await client.bill.findUniqueOrThrow({
    where: { id: input.billId },
  });

  return { payment, bill: toBillAfterPayment(bill) };
}
