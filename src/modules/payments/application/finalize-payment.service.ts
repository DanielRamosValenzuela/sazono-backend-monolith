import { ConflictException, Injectable } from '@nestjs/common';
import type { Payment } from '@prisma/client';
import {
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { lockBill } from '../../billing/application/lock-bill';
import { attributeTip } from './attribute-tip';
import {
  cashSessionRequiredError,
  findCashSessionContext,
} from './find-open-cash-session';

export const PaymentSource = {
  WEB_QR: 'WEB_QR',
  CASHIER: 'CASHIER',
  WAITER: 'WAITER',
} as const;

export type PaymentSource = (typeof PaymentSource)[keyof typeof PaymentSource];

export type FinalizePaymentInput = {
  attemptId: string;
  billId: string;
  billSplitParticipantId?: string;
  amount: Prisma.Decimal;
  currency: string;
  provider: string;
  providerReference?: string | null;
  tipAmount?: Prisma.Decimal;
  method?: PaymentMethod | null;
  staffUserId?: string | null;
  source?: PaymentSource;
  gatewayMeta?: Prisma.InputJsonObject;
  billAlreadyLocked?: boolean;
  attemptAlreadySucceeded?: boolean;
};

@Injectable()
export class FinalizePaymentService {
  async execute(
    tx: Prisma.TransactionClient,
    input: FinalizePaymentInput,
  ): Promise<Payment> {
    if (!input.billAlreadyLocked) {
      await lockBill(tx, input.billId);
    }

    if (!input.attemptAlreadySucceeded) {
      const updatedAttempts = await tx.paymentAttempt.updateMany({
        where: {
          id: input.attemptId,
          status: PaymentAttemptStatus.PENDING,
        },
        data: {
          status: PaymentAttemptStatus.SUCCEEDED,
          providerReference: input.providerReference ?? null,
        },
      });

      if (updatedAttempts.count === 0) {
        throw new ConflictException('El intento de pago ya fue resuelto.');
      }
    }

    const cashSessionId = await this.resolveCashSessionId(tx, input);

    const tipAttribution = input.tipAmount?.gt(0)
      ? {
          ...(await attributeTip(tx, input.billId)),
          tipAssignedAt: new Date(),
        }
      : {};

    return tx.payment.create({
      data: {
        billId: input.billId,
        paymentAttemptId: input.attemptAlreadySucceeded
          ? null
          : input.attemptId,
        billSplitParticipantId: input.billSplitParticipantId ?? null,
        amount: input.amount,
        currency: input.currency,
        provider: input.provider,
        providerReference: input.providerReference ?? null,
        status: PaymentStatus.PAID,
        paidAt: new Date(),
        tipAmount: input.tipAmount ?? new Prisma.Decimal(0),
        method: input.method ?? PaymentMethod.OTHER,
        staffUserId: input.staffUserId ?? null,
        cashSessionId,
        source: input.source ?? null,
        gatewayMeta: input.gatewayMeta ?? Prisma.DbNull,
        ...tipAttribution,
      },
    });
  }

  private async resolveCashSessionId(
    tx: Prisma.TransactionClient,
    input: FinalizePaymentInput,
  ): Promise<string | null> {
    if (!input.staffUserId) {
      return null;
    }

    const context = await findCashSessionContext(
      tx,
      input.billId,
      input.staffUserId,
    );

    if (!context) {
      return null;
    }

    const sessionId = context.cashSessionId;

    if (
      !sessionId &&
      input.method === PaymentMethod.CASH &&
      context.requireOpenCashSession
    ) {
      throw await cashSessionRequiredError(
        tx,
        context.branchId,
        input.staffUserId,
      );
    }

    return sessionId;
  }
}
