import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { PaymentAttemptStatus, Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { PushNotificationService } from '../../notifications/application/push-notification.service';
import { paymentNeedsReconciliation } from '../../notifications/domain/push-text';
import type { ChargePaymentResult } from './charge-payment.service';
import { FailPaymentService } from './fail-payment.service';
import {
  PAYMENT_GATEWAY_RESOLVER,
  type PaymentGatewayResolverPort,
} from './ports/payment-gateway-resolver.port';
import type { GatewayRefundOutcome } from './ports/payment-gateway.port';

export const AUTO_REFUND_FAILURE_REASON =
  'Cobro devuelto automáticamente: no se pudo registrar el pago.';
export const MANUAL_RECONCILIATION_FAILURE_REASON =
  'REQUIERE CONCILIACIÓN MANUAL: cobro aprobado sin pago registrado.';

const BOOKING_CONFLICT_STATUSES = [400, 409];
const MAX_ERROR_LENGTH = 250;

export type ApprovedGatewayCharge = Extract<
  ChargePaymentResult,
  { kind: 'SETTLED' }
>;

export type CompensationOutcome =
  'REFUNDED' | 'MANUAL_RECONCILIATION' | 'UNCHANGED';

export type CompensateApprovedChargeInput = {
  attemptId: string;
  billId: string;
  restaurantId: string;
  amount: Prisma.Decimal;
  currency: string;
  charge: ApprovedGatewayCharge;
  error: unknown;
};

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return message.slice(0, MAX_ERROR_LENGTH);
}

function isBookingConflict(error: unknown): boolean {
  return (
    error instanceof HttpException &&
    BOOKING_CONFLICT_STATUSES.includes(error.getStatus())
  );
}

@Injectable()
export class ApprovedChargeCompensationService {
  private readonly logger = new Logger(ApprovedChargeCompensationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly failPaymentService: FailPaymentService,
    @Inject(PAYMENT_GATEWAY_RESOLVER)
    private readonly paymentGatewayResolver: PaymentGatewayResolverPort,
    private readonly pushNotificationService: PushNotificationService,
  ) {}

  async execute(
    input: CompensateApprovedChargeInput,
  ): Promise<CompensationOutcome> {
    try {
      return await this.compensate(input);
    } catch (compensationError) {
      this.logger.error(
        `No se pudo compensar el cobro aprobado del intento ${input.attemptId} (${input.charge.providerName} ${input.charge.providerReference ?? 'sin referencia'}). Requiere revision manual.`,
        compensationError instanceof Error
          ? compensationError.stack
          : String(compensationError),
      );

      return 'UNCHANGED';
    }
  }

  private async compensate(
    input: CompensateApprovedChargeInput,
  ): Promise<CompensationOutcome> {
    const { attemptId, charge, error } = input;

    await this.prisma.paymentAttempt.updateMany({
      where: { id: attemptId, status: PaymentAttemptStatus.PENDING },
      data: {
        provider: charge.providerName,
        providerReference: charge.providerReference,
      },
    });

    if (!isBookingConflict(error)) {
      this.logger.error(
        `El cobro aprobado del intento ${attemptId} no se registro por un error transitorio (${describeError(error)}). Queda PENDING con su referencia para que el webhook o la conciliacion lo registren.`,
      );

      return 'UNCHANGED';
    }

    const current = await this.prisma.paymentAttempt.findUnique({
      where: { id: attemptId },
      select: {
        status: true,
        failureReason: true,
        payment: { select: { id: true } },
      },
    });

    if (!current || current.payment) {
      return 'UNCHANGED';
    }

    if (current.failureReason === MANUAL_RECONCILIATION_FAILURE_REASON) {
      return 'MANUAL_RECONCILIATION';
    }

    if (current.status !== PaymentAttemptStatus.PENDING) {
      this.logger.error(
        `El intento ${attemptId} esta ${current.status} sin pago registrado pero la pasarela aprobo el cobro ${charge.providerReference ?? 'sin referencia'}. Requiere revision manual.`,
      );

      return 'UNCHANGED';
    }

    const outcome = await this.requestRefund(input);

    if (outcome?.kind === 'REFUNDED') {
      await this.markRefunded(input, outcome);

      return 'REFUNDED';
    }

    await this.flagForManualReconciliation(input, outcome);

    return 'MANUAL_RECONCILIATION';
  }

  private async requestRefund(
    input: CompensateApprovedChargeInput,
  ): Promise<GatewayRefundOutcome | null> {
    const { attemptId, charge } = input;
    const reference = charge.providerReference;
    const resolved = (
      await this.paymentGatewayResolver.resolveAvailable(input.restaurantId)
    ).find((candidate) => candidate.provider === charge.providerName);
    const gateway = resolved?.gateway;

    if (!resolved || !gateway?.refund || !reference) {
      return null;
    }

    try {
      return await gateway.refund({
        restaurantId: input.restaurantId,
        refundId: attemptId,
        idempotencyKey: `auto-${attemptId}`,
        providerReference: reference,
        amount: input.amount,
        paymentAmount: input.amount,
        alreadyRefundedAmount: new Prisma.Decimal(0),
        currency: input.currency,
        credentials: resolved.credentials,
        gatewayMeta: charge.gatewayMeta ?? null,
      });
    } catch (refundError) {
      return {
        kind: 'AMBIGUOUS',
        raw: { error: describeError(refundError) },
      };
    }
  }

  private async markRefunded(
    input: CompensateApprovedChargeInput,
    outcome: Extract<GatewayRefundOutcome, { kind: 'REFUNDED' }>,
  ): Promise<void> {
    const { attemptId, charge } = input;

    await this.prisma.$transaction(async (tx) => {
      await this.failPaymentService.execute(tx, {
        attemptId,
        providerReference: charge.providerReference,
        failureReason: AUTO_REFUND_FAILURE_REASON,
      });
      await this.audit(tx, input, 'PAYMENT_CHARGE_AUTO_REFUNDED', {
        providerRefundReference: outcome.providerRefundReference ?? null,
      });
    });

    this.logger.warn(
      `El cobro aprobado del intento ${attemptId} se devolvio automaticamente porque no se pudo registrar el pago (${describeError(input.error)}).`,
    );
  }

  private async flagForManualReconciliation(
    input: CompensateApprovedChargeInput,
    outcome: GatewayRefundOutcome | null,
  ): Promise<void> {
    const { attemptId } = input;

    const branchId = await this.prisma.$transaction(async (tx) => {
      await tx.paymentAttempt.updateMany({
        where: { id: attemptId, status: PaymentAttemptStatus.PENDING },
        data: { failureReason: MANUAL_RECONCILIATION_FAILURE_REASON },
      });

      return this.audit(tx, input, 'PAYMENT_CHARGE_ORPHANED', {
        refundOutcome: outcome?.kind ?? 'NOT_ATTEMPTED',
        refundFailureReason:
          outcome?.kind === 'REJECTED' ? outcome.failureReason : null,
      });
    });

    this.logger.error(
      `El cobro aprobado del intento ${attemptId} (${input.charge.providerName} ${input.charge.providerReference ?? 'sin referencia'}) no se pudo registrar ni devolver automaticamente (${outcome?.kind ?? 'sin intento de devolucion'}). Requiere conciliacion manual.`,
    );

    await this.alertStaff(input, branchId);
  }

  private async alertStaff(
    input: CompensateApprovedChargeInput,
    branchId: string | null,
  ): Promise<void> {
    if (!branchId) {
      return;
    }

    try {
      await this.pushNotificationService.notifyBranchRoles(
        branchId,
        [Role.ADMIN, Role.SUPERVISOR],
        (locale) => ({
          ...paymentNeedsReconciliation(locale),
          data: {
            type: 'PAYMENT_CHARGE_ORPHANED',
            attemptId: input.attemptId,
            billId: input.billId,
          },
        }),
      );
    } catch (error) {
      this.logger.error(
        `No se pudo avisar al personal del cobro por conciliar del intento ${input.attemptId}: ${describeError(error)}`,
      );
    }
  }

  private async audit(
    tx: Prisma.TransactionClient,
    input: CompensateApprovedChargeInput,
    action: string,
    extra: Record<string, string | null>,
  ): Promise<string | null> {
    const bill = await tx.bill.findUnique({
      where: { id: input.billId },
      select: { branchId: true },
    });

    await this.auditService.record(tx, {
      restaurantId: input.restaurantId,
      branchId: bill?.branchId ?? null,
      actorStaffUserId: null,
      actorRole: null,
      action,
      entityType: 'PaymentAttempt',
      entityId: input.attemptId,
      after: {
        billId: input.billId,
        provider: input.charge.providerName,
        providerReference: input.charge.providerReference ?? null,
        amount: input.amount.toString(),
        currency: input.currency,
        bookingError: describeError(input.error),
        ...extra,
      },
    });

    return bill?.branchId ?? null;
  }
}
