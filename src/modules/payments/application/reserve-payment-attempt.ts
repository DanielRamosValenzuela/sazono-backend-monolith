import { ConflictException } from '@nestjs/common';
import {
  BillStatus,
  type PaymentAttempt,
  PaymentAttemptStatus,
  type Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill, lockBill } from '../../billing/application/lock-bill';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import { PAYABLE_PARTICIPANT_STATUSES } from './reconcile-bill-split';
import { mapPaymentTransactionError } from './release-failed-attempt';

export const PAYMENT_DUPLICATE_WINDOW_MS = 30 * 1000;

const PAYABLE_BILL_STATUSES: BillStatus[] = [
  BillStatus.OPEN,
  BillStatus.PARTIALLY_PAID,
];

export type ReservePaymentAttemptInput = {
  billId: string;
  amount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  provider: string;
  orderId?: string;
  principalAmount?: Prisma.Decimal;
  participant?: { id: string; paidAmount: Prisma.Decimal };
};

type BillBalance = {
  status: BillStatus;
  remainingAmount: Prisma.Decimal;
};

export async function reservePaymentAttempt(
  prisma: PrismaService,
  input: ReservePaymentAttemptInput,
): Promise<PaymentAttempt> {
  try {
    return await prisma.$transaction(async (tx) => {
      const bill =
        input.principalAmount || input.participant
          ? await lockAndReadBill(tx, input.billId)
          : await lockOnly(tx, input.billId);

      await assertNoActiveTerminalCharge(tx, input.billId);

      if (bill) {
        await assertAmountFitsBill(tx, input, bill);
      }

      await assertNoDuplicateInFlight(tx, input);

      return tx.paymentAttempt.create({
        data: {
          billId: input.billId,
          orderId: input.orderId ?? null,
          billSplitParticipantId: input.participant?.id ?? null,
          amount: input.amount,
          tipAmount: input.tipAmount,
          provider: input.provider,
          status: PaymentAttemptStatus.PENDING,
        },
      });
    });
  } catch (error) {
    throw mapPaymentTransactionError(error);
  }
}

async function lockOnly(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<null> {
  await lockBill(tx, billId);

  return null;
}

export function assertBillAcceptsPayments(bill: BillBalance): void {
  if (!PAYABLE_BILL_STATUSES.includes(bill.status)) {
    throw new ConflictException(
      'La cuenta indicada no admite pagos en su estado actual.',
    );
  }
}

export function assertPrincipalFitsBill(
  bill: BillBalance,
  principal: Prisma.Decimal,
): void {
  assertBillAcceptsPayments(bill);

  if (principal.gt(bill.remainingAmount)) {
    throw new ConflictException({
      message: 'El monto pagado supera el saldo pendiente de la cuenta.',
      code: 'PAYMENT_EXCEEDS_REMAINING',
      remainingAmount: bill.remainingAmount.toString(),
    });
  }
}

async function assertAmountFitsBill(
  tx: Prisma.TransactionClient,
  input: ReservePaymentAttemptInput,
  bill: BillBalance,
): Promise<void> {
  if (input.participant) {
    assertBillAcceptsPayments(bill);

    const participant = await tx.billSplitParticipant.findUnique({
      where: { id: input.participant.id },
      select: { status: true, allocatedAmount: true, paidAmount: true },
    });

    if (
      !participant ||
      !PAYABLE_PARTICIPANT_STATUSES.includes(participant.status) ||
      !participant.paidAmount.equals(input.participant.paidAmount)
    ) {
      throw new ConflictException(
        'Este participante ya completó su pago o fue cancelado.',
      );
    }

    const allocationRemaining = participant.allocatedAmount.sub(
      participant.paidAmount,
    );

    if (allocationRemaining.gt(bill.remainingAmount)) {
      throw new ConflictException({
        message:
          'La cuenta cambió desde que se creó la división. Pide un nuevo enlace de pago al personal.',
        code: 'SPLIT_OUT_OF_SYNC',
        remainingAmount: bill.remainingAmount.toString(),
      });
    }

    return;
  }

  assertPrincipalFitsBill(bill, input.principalAmount as Prisma.Decimal);
}

async function assertNoDuplicateInFlight(
  tx: Prisma.TransactionClient,
  input: ReservePaymentAttemptInput,
): Promise<void> {
  if (!input.orderId && !input.participant) {
    return;
  }

  const inFlight = await tx.paymentAttempt.findFirst({
    where: {
      status: PaymentAttemptStatus.PENDING,
      providerReference: null,
      createdAt: { gte: new Date(Date.now() - PAYMENT_DUPLICATE_WINDOW_MS) },
      ...(input.orderId
        ? { orderId: input.orderId }
        : { billSplitParticipantId: input.participant?.id }),
    },
    select: { id: true },
  });

  if (inFlight) {
    throw new ConflictException({
      message:
        'Ya hay un pago en curso para esta cuenta. Espera unos segundos antes de reintentar.',
      code: 'PAYMENT_IN_PROGRESS',
    });
  }
}
