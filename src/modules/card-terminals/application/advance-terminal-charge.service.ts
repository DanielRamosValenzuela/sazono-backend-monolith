import { ConflictException, Injectable, Logger } from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
  TerminalChargeStatus,
  type CardTerminal,
  type TerminalCharge,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import { applyPaymentToBill } from '../../payments/application/apply-payment-to-bill';
import { billNotPayableException } from '../../payments/application/bill-not-payable';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import {
  FinalizePaymentService,
  PaymentSource,
} from '../../payments/application/finalize-payment.service';
import { isPollableCharge } from '../domain/terminal-charge-state';
import { CardTerminalRegistry } from '../infrastructure/card-terminal-registry.service';
import { CardTerminalsConfigService } from './card-terminals-config.service';
import type {
  CardTerminalPort,
  TerminalApproval,
  TerminalChargeRequest,
} from './ports/card-terminal.port';

export type TerminalWithBranch = CardTerminal & {
  branch: { restaurantId: string };
};

export type ChargeWithTerminal = TerminalCharge & {
  terminal: TerminalWithBranch;
};

export const TERMINAL_INCLUDE = {
  terminal: { include: { branch: { select: { restaurantId: true } } } },
} as const;

export type ApproveOptions = {
  from: TerminalChargeStatus[];
  manual: boolean;
  resolvedBy: string | null;
  note: string | null;
};

const PAYABLE: BillStatus[] = [BillStatus.OPEN, BillStatus.PARTIALLY_PAID];
const MAX_REASON = 300;
const FINISHED_WITHOUT_PAYMENT: TerminalChargeStatus[] = [
  TerminalChargeStatus.DECLINED,
  TerminalChargeStatus.CANCELLED,
  TerminalChargeStatus.EXPIRED,
];

export function providerNameFor(adapter: CardTerminal['adapter']): string {
  return `TERMINAL_${adapter}`;
}

export function toTerminalRequest(
  charge: ChargeWithTerminal,
): TerminalChargeRequest {
  const config = charge.terminal.config;

  return {
    chargeId: charge.id,
    restaurantId: charge.terminal.branch.restaurantId,
    totalAmount: charge.amount.add(charge.tipAmount).toNumber(),
    currency: charge.currency,
    providerReference: charge.providerReference,
    sentAt: charge.sentAt,
    terminal: {
      id: charge.terminal.id,
      externalId: charge.terminal.externalId,
      config:
        config && typeof config === 'object' && !Array.isArray(config)
          ? config
          : {},
    },
  };
}

function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : 'Error desconocido').slice(
    0,
    MAX_REASON,
  );
}

@Injectable()
export class AdvanceTerminalChargeService {
  private readonly logger = new Logger(AdvanceTerminalChargeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CardTerminalRegistry,
    private readonly finalize: FinalizePaymentService,
    private readonly config: CardTerminalsConfigService,
  ) {}

  async advance(chargeId: string): Promise<ChargeWithTerminal | null> {
    const charge = await this.load(chargeId);

    if (!charge || !isPollableCharge(charge.status)) {
      return charge;
    }

    if (charge.status === TerminalChargeStatus.PENDING) {
      if (Date.now() - charge.createdAt.getTime() > this.config.unsentGraceMs) {
        await this.transition(charge.id, [TerminalChargeStatus.PENDING], {
          status: TerminalChargeStatus.UNKNOWN,
          failureReason:
            'No se pudo confirmar si el cobro llego al terminal. Revisa el terminal y resuelve manualmente.',
        });

        return this.load(chargeId);
      }

      return charge;
    }

    const port = this.registry.get(charge.terminal.adapter);
    const request = toTerminalRequest(charge);
    let pollError: string | null = null;

    try {
      const result = await port.poll(request);

      if (result.kind === 'APPROVED') {
        await this.approve(charge, result.approval, {
          from: [TerminalChargeStatus.SENT],
          manual: false,
          resolvedBy: null,
          note: null,
        });

        return this.load(chargeId);
      }

      if (result.kind === 'DECLINED' || result.kind === 'CANCELLED') {
        await this.transition(charge.id, [TerminalChargeStatus.SENT], {
          status:
            result.kind === 'DECLINED'
              ? TerminalChargeStatus.DECLINED
              : TerminalChargeStatus.CANCELLED,
          failureReason: result.reason.slice(0, MAX_REASON),
        });

        return this.load(chargeId);
      }
    } catch (error) {
      pollError = reasonOf(error);
    }

    if (charge.expiresAt && charge.expiresAt.getTime() <= Date.now()) {
      await this.expire(charge, port, request, pollError);

      return this.load(chargeId);
    }

    return charge;
  }

  async approve(
    charge: ChargeWithTerminal,
    approval: TerminalApproval,
    options: ApproveOptions,
  ): Promise<void> {
    const provider = providerNameFor(charge.terminal.adapter);
    const total = charge.amount.add(charge.tipAmount);

    try {
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.terminalCharge.updateMany({
          where: { id: charge.id, status: { in: options.from } },
          data: {
            status: TerminalChargeStatus.APPROVED,
            providerReference: approval.providerReference,
            authorizationCode: approval.authorizationCode,
            cardBrand: approval.cardBrand,
            cardLast4: approval.cardLast4,
            paymentMethod: approval.paymentMethod,
            manualResolution: options.manual,
            resolvedByStaffId: options.resolvedBy,
            resolutionNote: options.note,
            failureReason: null,
            completedAt: new Date(),
          },
        });

        if (claimed.count === 0) {
          return;
        }

        await lockBill(tx, charge.billId);

        const bill = await tx.bill.findUniqueOrThrow({
          where: { id: charge.billId },
          select: { status: true, remainingAmount: true },
        });

        if (!PAYABLE.includes(bill.status)) {
          throw billNotPayableException(
            'La cuenta ya no admite pagos en su estado actual.',
          );
        }

        if (charge.amount.gt(bill.remainingAmount)) {
          throw new ConflictException(
            'El monto cobrado supera el saldo pendiente de la cuenta.',
          );
        }

        const attempt = await tx.paymentAttempt.create({
          data: {
            billId: charge.billId,
            amount: total,
            tipAmount: charge.tipAmount,
            provider,
            providerReference: approval.providerReference,
            status: PaymentAttemptStatus.PENDING,
          },
        });

        const payment = await this.finalize.execute(tx, {
          attemptId: attempt.id,
          billId: charge.billId,
          amount: total,
          currency: charge.currency,
          provider,
          providerReference: approval.providerReference,
          tipAmount: charge.tipAmount,
          method: approval.paymentMethod,
          staffUserId: charge.requestedByStaffId,
          source: PaymentSource.CASHIER,
          gatewayMeta: {
            terminalChargeId: charge.id,
            terminalId: charge.terminalId,
            authorizationCode: approval.authorizationCode,
            cardBrand: approval.cardBrand,
            cardLast4: approval.cardLast4,
            manualResolution: options.manual,
          },
        });

        await applyPaymentToBill(tx, charge.billId, total, charge.tipAmount);
        await reconcileBillSplit(tx, charge.billId);

        await tx.terminalCharge.update({
          where: { id: charge.id },
          data: { paymentId: payment.id },
        });
      });
    } catch (error) {
      if (options.manual) {
        throw error;
      }

      this.logger.error(
        `Cobro ${charge.id} aprobado en el terminal pero no registrado: ${reasonOf(error)}`,
      );
      await this.transition(charge.id, options.from, {
        status: TerminalChargeStatus.UNKNOWN,
        failureReason: `Aprobado en el terminal pero no se pudo registrar: ${reasonOf(error)}`,
        providerReference: approval.providerReference,
        authorizationCode: approval.authorizationCode,
        cardBrand: approval.cardBrand,
        cardLast4: approval.cardLast4,
        paymentMethod: approval.paymentMethod,
      });
    }
  }

  async transition(
    chargeId: string,
    from: TerminalChargeStatus[],
    data: Prisma.TerminalChargeUpdateManyMutationInput,
  ): Promise<boolean> {
    const status = data.status as TerminalChargeStatus | undefined;
    const result = await this.prisma.terminalCharge.updateMany({
      where: { id: chargeId, status: { in: from } },
      data: {
        ...data,
        ...(status && FINISHED_WITHOUT_PAYMENT.includes(status)
          ? { completedAt: new Date() }
          : {}),
      },
    });

    return result.count > 0;
  }

  load(chargeId: string): Promise<ChargeWithTerminal | null> {
    return this.prisma.terminalCharge.findUnique({
      where: { id: chargeId },
      include: TERMINAL_INCLUDE,
    });
  }

  private async expire(
    charge: ChargeWithTerminal,
    port: CardTerminalPort,
    request: TerminalChargeRequest,
    pollError: string | null,
  ): Promise<void> {
    let reason = pollError;

    try {
      const { cancelled } = await port.cancel(request);

      if (cancelled) {
        await this.transition(charge.id, [TerminalChargeStatus.SENT], {
          status: TerminalChargeStatus.EXPIRED,
          failureReason: 'El cliente no pago a tiempo.',
        });

        return;
      }
    } catch (error) {
      reason = reason ?? reasonOf(error);
    }

    await this.transition(charge.id, [TerminalChargeStatus.SENT], {
      status: TerminalChargeStatus.UNKNOWN,
      failureReason: reason
        ? `Sin respuesta del terminal: ${reason}`.slice(0, MAX_REASON)
        : 'El terminal no confirmo el resultado a tiempo.',
    });
  }
}
