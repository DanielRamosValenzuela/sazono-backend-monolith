import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Bill, PaymentAttempt } from '@prisma/client';
import {
  BillSplitParticipantStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentGatewayProvider,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import { applyOrderChargeToBill } from '../../orders/application/apply-order-charge-to-bill';
import {
  ORDER_CREATED_EVENT,
  type OrderCreatedEvent,
} from '../../orders/domain/order-events';
import { routeOrderToStations } from '../../orders/application/route-order-to-stations';
import { enqueueStationTicketPrintsAfterCommit } from '../../printing/application/enqueue-station-ticket-print';
import { applyPaymentToBill } from './apply-payment-to-bill';
import type { BillAfterPayment } from './apply-payment-to-bill';
import {
  ApprovedChargeCompensationService,
  MANUAL_RECONCILIATION_FAILURE_REASON,
} from './approved-charge-compensation.service';
import { assertNever } from '../domain/assert-never';
import {
  ABORTED_FAILURE_REASON,
  AUTO_REFUNDED_FAILURE_REASON,
  failureCodeFor,
  GENERIC_REJECTED_FAILURE_REASON,
  MISSING_ADAPTER_FAILURE_REASON,
  MISSING_PROVIDER_REFERENCE_FAILURE_REASON,
  NETWORK_ERROR_FAILURE_REASON,
  NOT_FOUND_AT_PROVIDER_FAILURE_REASON,
  TIMEOUT_FAILURE_REASON,
  UNEXPECTED_REDIRECT_FAILURE_REASON,
  UNKNOWN_TOKEN_FAILURE_REASON,
  UNRECONCILED_APPROVAL_FAILURE_REASON,
} from '../domain/redirect-failure-reasons';
import type { ConfirmRedirectFailureCode } from '../domain/redirect-failure-reasons';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { mapPaymentResult } from './payment-result-mapper';
import type { PaidOrderSummary } from './payment-result-mapper';
import { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';
import {
  PAYMENT_GATEWAY_RESOLVER,
  type PaymentGatewayResolverPort,
} from './ports/payment-gateway-resolver.port';
import type {
  GatewayChargeOutcome,
  GatewayCredentials,
  GatewayPaymentDetails,
  GatewayPaymentSnapshot,
} from './ports/payment-gateway.port';
import { reconcileBillSplit } from './reconcile-bill-split';
import { PARTICIPANT_NOT_PAYABLE_BODY } from './reserve-payment-attempt';
import { updateBillSplitStatus } from './update-bill-split-status';
import type { PaymentResultResponseDto } from '../presentation/http/dto/payments.dto';

export type ConfirmRedirectPaymentInput = {
  tokenWs?: string;
  tbkToken?: string;
};

export type ConfirmRedirectPaymentStatus =
  'APPROVED' | 'REJECTED' | 'ABORTED' | 'TIMEOUT';

export type ConfirmRedirectContextKind = 'ORDER' | 'BILL' | 'SPLIT_PARTICIPANT';

export type ConfirmRedirectContext = {
  kind: ConfirmRedirectContextKind;
  restaurantName: string;
  branchName: string;
  tableLabel: string | null;
};

export type ConfirmRedirectPaymentResult = {
  status: ConfirmRedirectPaymentStatus;
  payment: PaymentResultResponseDto | null;
  failureReason?: string;
  failureCode?: ConfirmRedirectFailureCode;
  context?: ConfirmRedirectContext | null;
};

export type ReconcileAttemptOutcome =
  | { kind: 'APPROVED'; payment: PaymentResultResponseDto }
  | { kind: 'REJECTED'; failureReason: string }
  | { kind: 'STILL_PENDING' };

const PAYABLE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

type ApprovedPayment = {
  payment: PaymentResultResponseDto;
  routedOrder?: OrderCreatedEvent;
  ticketIds?: string[];
};

type AttemptContext = {
  currency: string;
  restaurantId: string;
};

type AttemptBill = {
  branch: {
    name: string;
    restaurantId: string;
    restaurant: { name: string; currency: string };
  };
  tableSession: { isCounter: boolean; table: { code: string } };
};

type AttemptWithBill = PaymentAttempt & { bill?: AttemptBill | null };

@Injectable()
export class ConfirmRedirectPaymentService {
  private readonly logger = new Logger(ConfirmRedirectPaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentGatewayRegistry: PaymentGatewayRegistry,
    @Inject(PAYMENT_GATEWAY_RESOLVER)
    private readonly paymentGatewayResolver: PaymentGatewayResolverPort,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
    private readonly eventEmitter: EventEmitter2,
    private readonly approvedChargeCompensation: ApprovedChargeCompensationService,
  ) {}

  async execute(
    input: ConfirmRedirectPaymentInput,
  ): Promise<ConfirmRedirectPaymentResult> {
    const token = input.tokenWs || input.tbkToken;

    if (!token) {
      return this.withReturnInfo(
        {
          status: 'TIMEOUT',
          payment: null,
          failureReason: TIMEOUT_FAILURE_REASON,
        },
        null,
      );
    }

    const attempt = await this.findAttemptByToken(token);

    try {
      const result = input.tokenWs
        ? await this.confirmToken(token, attempt)
        : await this.abortToken(attempt);

      return this.withReturnInfo(result, attempt);
    } catch (error) {
      return this.resolveAfterConflict(error, token, attempt);
    }
  }

  async reconcilePendingAttempt(
    attempt: PaymentAttempt,
    options: { rejectWhenMissingAtProvider?: boolean } = {},
  ): Promise<ReconcileAttemptOutcome> {
    if (this.isFlaggedForManualReconciliation(attempt)) {
      return {
        kind: 'REJECTED',
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      };
    }

    const gateway = this.paymentGatewayRegistry.get(
      attempt.provider as PaymentGatewayProvider,
    );

    if (!gateway) {
      return this.rejectUnresolvableAttempt(
        attempt,
        MISSING_ADAPTER_FAILURE_REASON,
      );
    }

    if (!attempt.providerReference && !gateway.findByExternalReference) {
      return this.rejectUnresolvableAttempt(
        attempt,
        MISSING_PROVIDER_REFERENCE_FAILURE_REASON,
      );
    }

    const credentials = await this.resolveCredentials(attempt);
    const snapshot = attempt.providerReference
      ? await gateway.getPayment(attempt.providerReference, credentials)
      : ((await gateway.findByExternalReference?.(attempt.id, credentials)) ??
        null);

    if (!snapshot && options.rejectWhenMissingAtProvider === false) {
      return { kind: 'STILL_PENDING' };
    }

    if (!snapshot) {
      return this.rejectUnresolvableAttempt(
        attempt,
        NOT_FOUND_AT_PROVIDER_FAILURE_REASON,
      );
    }

    return this.applySnapshotOutcome(attempt, snapshot);
  }

  async applySnapshotOutcome(
    attempt: PaymentAttempt,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<ReconcileAttemptOutcome> {
    switch (snapshot.outcome) {
      case 'PENDING':
        return { kind: 'STILL_PENDING' };
      case 'APPROVED':
      case 'REJECTED': {
        const outcome: GatewayChargeOutcome = {
          kind: 'SETTLED',
          result: snapshot.outcome,
          providerReference: snapshot.providerReference,
          rawStatus: snapshot.rawStatus,
          rawStatusDetail: snapshot.rawStatusDetail,
          paymentMethod: snapshot.paymentMethod,
          gatewayMeta: snapshot.gatewayMeta,
        };
        const result = await this.applyOutcome(attempt, outcome);

        if (result.status === 'APPROVED' && result.payment) {
          return { kind: 'APPROVED', payment: result.payment };
        }

        return {
          kind: 'REJECTED',
          failureReason:
            result.failureReason ?? GENERIC_REJECTED_FAILURE_REASON,
        };
      }
      default:
        return assertNever(snapshot.outcome);
    }
  }

  async rejectUnresolvableAttempt(
    attempt: PaymentAttempt,
    failureReason: string,
  ): Promise<ReconcileAttemptOutcome> {
    await this.prisma.$transaction((tx) =>
      this.failAttempt(tx, attempt, failureReason),
    );

    return { kind: 'REJECTED', failureReason };
  }

  private async confirmToken(
    token: string,
    attempt: AttemptWithBill | null,
  ): Promise<ConfirmRedirectPaymentResult> {
    if (!attempt) {
      return {
        status: 'REJECTED',
        payment: null,
        failureReason: UNKNOWN_TOKEN_FAILURE_REASON,
      };
    }

    const reused = await this.reuseResolvedAttempt(attempt);

    if (reused) {
      return reused;
    }

    const gateway = this.paymentGatewayRegistry.get(
      attempt.provider as PaymentGatewayProvider,
    );

    if (!gateway?.confirmRedirect) {
      this.logger.error(
        `No hay un adapter con confirmRedirect registrado para el proveedor ${attempt.provider} (intento ${attempt.id}).`,
      );
      await this.failPaymentService.execute(this.prisma, {
        attemptId: attempt.id,
        providerReference: token,
        failureReason: MISSING_ADAPTER_FAILURE_REASON,
      });

      return {
        status: 'REJECTED',
        payment: null,
        failureReason: MISSING_ADAPTER_FAILURE_REASON,
      };
    }

    const credentials = await this.resolveCredentials(attempt);
    const outcome = await gateway.confirmRedirect(token, credentials);

    return this.applyOutcome(attempt, outcome);
  }

  private async abortToken(
    attempt: AttemptWithBill | null,
  ): Promise<ConfirmRedirectPaymentResult> {
    if (!attempt) {
      return {
        status: 'ABORTED',
        payment: null,
        failureReason: ABORTED_FAILURE_REASON,
      };
    }

    const reused = await this.reuseResolvedAttempt(attempt);

    if (reused) {
      return reused;
    }

    await this.prisma.$transaction((tx) =>
      this.failAttempt(tx, attempt, ABORTED_FAILURE_REASON),
    );

    return {
      status: 'ABORTED',
      payment: null,
      failureReason: ABORTED_FAILURE_REASON,
    };
  }

  private async resolveAfterConflict(
    error: unknown,
    token: string,
    attempt: AttemptWithBill | null,
  ): Promise<ConfirmRedirectPaymentResult> {
    if (!(error instanceof ConflictException) || !attempt) {
      throw error;
    }

    const refreshed = await this.findAttemptByToken(token);
    const reused = refreshed
      ? await this.reuseResolvedAttempt(refreshed)
      : null;

    if (!refreshed || !reused) {
      throw error;
    }

    this.logger.log(
      `El retorno del intento ${attempt.id} ya fue resuelto por otra solicitud concurrente.`,
    );

    return this.withReturnInfo(reused, refreshed);
  }

  private withReturnInfo(
    result: ConfirmRedirectPaymentResult,
    attempt: AttemptWithBill | null,
  ): ConfirmRedirectPaymentResult {
    const failureCode = failureCodeFor(result.status, result.failureReason);

    return {
      ...result,
      ...(failureCode ? { failureCode } : {}),
      context: this.buildReturnContext(attempt),
    };
  }

  private buildReturnContext(
    attempt: AttemptWithBill | null,
  ): ConfirmRedirectContext | null {
    if (!attempt?.bill) {
      return null;
    }

    const { branch, tableSession } = attempt.bill;

    return {
      kind: attempt.orderId
        ? 'ORDER'
        : attempt.billSplitParticipantId
          ? 'SPLIT_PARTICIPANT'
          : 'BILL',
      restaurantName: branch.restaurant.name,
      branchName: branch.name,
      tableLabel: tableSession.isCounter ? null : tableSession.table.code,
    };
  }

  private async findAttemptByToken(
    token: string,
  ): Promise<AttemptWithBill | null> {
    const redirectProviders = this.paymentGatewayRegistry
      .getAll()
      .filter((gateway) => gateway.checkoutMode === 'redirect')
      .map((gateway) => gateway.providerName);

    if (redirectProviders.length === 0) {
      return null;
    }

    return this.prisma.paymentAttempt.findFirst({
      where: {
        providerReference: token,
        provider: { in: redirectProviders },
      },
      orderBy: { createdAt: 'desc' },
      relationLoadStrategy: 'join',
      include: {
        bill: {
          select: {
            branch: {
              select: {
                name: true,
                restaurantId: true,
                restaurant: { select: { name: true, currency: true } },
              },
            },
            tableSession: {
              select: {
                isCounter: true,
                table: { select: { code: true } },
              },
            },
          },
        },
      },
    });
  }

  private isFlaggedForManualReconciliation(attempt: PaymentAttempt): boolean {
    return (
      attempt.status === PaymentAttemptStatus.PENDING &&
      attempt.failureReason === MANUAL_RECONCILIATION_FAILURE_REASON
    );
  }

  private async reuseResolvedAttempt(
    attempt: AttemptWithBill,
  ): Promise<ConfirmRedirectPaymentResult | null> {
    if (this.isFlaggedForManualReconciliation(attempt)) {
      return {
        status: 'REJECTED',
        payment: null,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      };
    }

    if (attempt.status === PaymentAttemptStatus.PENDING) {
      return null;
    }

    if (attempt.status === PaymentAttemptStatus.SUCCEEDED) {
      const payment = await this.prisma.payment.findFirst({
        where: attempt.providerReference
          ? {
              provider: attempt.provider,
              providerReference: attempt.providerReference,
            }
          : { paymentAttemptId: attempt.id },
      });

      if (!payment) {
        return {
          status: 'REJECTED',
          payment: null,
          failureReason:
            attempt.failureReason ?? GENERIC_REJECTED_FAILURE_REASON,
        };
      }

      const bill = await this.prisma.bill.findUniqueOrThrow({
        where: { id: payment.billId },
      });

      return {
        status: 'APPROVED',
        payment: mapPaymentResult(
          payment,
          this.toBillAfterPayment(bill),
          await this.resolveOrderSummary(attempt),
        ),
      };
    }

    return {
      status: 'REJECTED',
      payment: null,
      failureReason: attempt.failureReason ?? GENERIC_REJECTED_FAILURE_REASON,
    };
  }

  private async resolveCredentials(
    attempt: AttemptWithBill,
  ): Promise<GatewayCredentials> {
    const context = await this.resolveAttemptContext(attempt);

    if (!context) {
      return {};
    }

    const availableGateways =
      await this.paymentGatewayResolver.resolveAvailable(context.restaurantId);
    const resolvedGateway = availableGateways.find(
      (candidate) => candidate.provider === attempt.provider,
    );

    return resolvedGateway?.credentials ?? {};
  }

  private async resolveAttemptContext(
    attempt: AttemptWithBill,
  ): Promise<AttemptContext | null> {
    if (attempt.bill) {
      return {
        currency: attempt.bill.branch.restaurant.currency,
        restaurantId: attempt.bill.branch.restaurantId,
      };
    }

    if (!attempt.billId) {
      return null;
    }

    const bill = await this.prisma.bill.findUnique({
      where: { id: attempt.billId },
      select: {
        branch: {
          select: {
            restaurantId: true,
            restaurant: { select: { currency: true } },
          },
        },
      },
    });

    if (!bill) {
      return null;
    }

    return {
      currency: bill.branch.restaurant.currency,
      restaurantId: bill.branch.restaurantId,
    };
  }

  private async applyOutcome(
    attempt: PaymentAttempt,
    outcome: GatewayChargeOutcome,
  ): Promise<ConfirmRedirectPaymentResult> {
    switch (outcome.kind) {
      case 'REDIRECT': {
        this.logger.error(
          `confirmRedirect devolvio un REDIRECT inesperado para el intento ${attempt.id}.`,
        );
        await this.failPaymentService.execute(this.prisma, {
          attemptId: attempt.id,
          providerReference: outcome.providerReference,
          failureReason: UNEXPECTED_REDIRECT_FAILURE_REASON,
        });

        return {
          status: 'REJECTED',
          payment: null,
          failureReason: UNEXPECTED_REDIRECT_FAILURE_REASON,
        };
      }
      case 'SETTLED':
        return this.applySettledOutcome(attempt, outcome);
      default:
        return assertNever(outcome);
    }
  }

  private async applySettledOutcome(
    attempt: PaymentAttempt,
    outcome: Extract<GatewayChargeOutcome, { kind: 'SETTLED' }>,
  ): Promise<ConfirmRedirectPaymentResult> {
    switch (outcome.result) {
      case 'APPROVED':
        return this.approve(attempt, outcome);
      case 'REJECTED': {
        if (outcome.failureReason === NETWORK_ERROR_FAILURE_REASON) {
          return this.resolveNetworkError(attempt);
        }

        const failureReason =
          outcome.failureReason ?? GENERIC_REJECTED_FAILURE_REASON;

        await this.prisma.$transaction((tx) =>
          this.failAttempt(
            tx,
            attempt,
            failureReason,
            outcome.providerReference,
          ),
        );

        return { status: 'REJECTED', payment: null, failureReason };
      }
      default:
        return assertNever(outcome.result);
    }
  }

  private async resolveNetworkError(
    attempt: AttemptWithBill,
  ): Promise<ConfirmRedirectPaymentResult> {
    const reconciled = await this.reconcilePendingAttempt(attempt, {
      rejectWhenMissingAtProvider: false,
    });

    this.logger.warn(
      `Error de red al confirmar el intento ${attempt.id}; resultado de la reconciliacion: ${reconciled.kind}.`,
    );

    switch (reconciled.kind) {
      case 'APPROVED':
        return { status: 'APPROVED', payment: reconciled.payment };
      case 'REJECTED':
        return {
          status: 'REJECTED',
          payment: null,
          failureReason: reconciled.failureReason,
        };
      case 'STILL_PENDING':
        return {
          status: 'REJECTED',
          payment: null,
          failureReason: NETWORK_ERROR_FAILURE_REASON,
        };
      default:
        return assertNever(reconciled);
    }
  }

  private async approve(
    attempt: PaymentAttempt,
    outcome: Extract<GatewayChargeOutcome, { kind: 'SETTLED' }>,
  ): Promise<ConfirmRedirectPaymentResult> {
    if (!attempt.billId || attempt.amount === null) {
      this.logger.error(
        `El proveedor aprobo el intento ${attempt.id} pero falta billId o amount para reconciliarlo automaticamente.`,
      );
      await this.failPaymentService.execute(this.prisma, {
        attemptId: attempt.id,
        providerReference: outcome.providerReference,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      });

      return {
        status: 'REJECTED',
        payment: null,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      };
    }

    const context = await this.resolveAttemptContext(attempt);

    if (!context) {
      this.logger.error(
        `No se pudo resolver el contexto (cuenta/restaurante) del intento ${attempt.id} tras la aprobacion.`,
      );
      await this.failPaymentService.execute(this.prisma, {
        attemptId: attempt.id,
        providerReference: outcome.providerReference,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      });

      return {
        status: 'REJECTED',
        payment: null,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      };
    }

    let approved: ApprovedPayment;

    try {
      approved = await this.prisma.$transaction((tx) =>
        this.finalizeApproved(tx, attempt, context, outcome),
      );
    } catch (error) {
      return this.resolveUnbookableApproval(attempt, context, outcome, error);
    }

    const { payment, routedOrder, ticketIds } = approved;

    if (ticketIds) {
      await enqueueStationTicketPrintsAfterCommit(this.prisma, ticketIds);
    }

    if (routedOrder) {
      try {
        this.eventEmitter.emit(ORDER_CREATED_EVENT, routedOrder);
      } catch (error) {
        this.logger.error(
          `No se pudo emitir ${ORDER_CREATED_EVENT} para la orden ${routedOrder.orderId}.`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return { status: 'APPROVED', payment };
  }

  private async resolveUnbookableApproval(
    attempt: PaymentAttempt,
    context: AttemptContext,
    outcome: Extract<GatewayChargeOutcome, { kind: 'SETTLED' }>,
    error: unknown,
  ): Promise<ConfirmRedirectPaymentResult> {
    const compensation = await this.approvedChargeCompensation.execute({
      attemptId: attempt.id,
      billId: attempt.billId as string,
      restaurantId: context.restaurantId,
      amount: attempt.amount as Prisma.Decimal,
      currency: context.currency,
      charge: {
        kind: 'SETTLED',
        approved: true,
        providerName: attempt.provider,
        providerReference:
          outcome.providerReference ?? attempt.providerReference ?? undefined,
        paymentMethod: outcome.paymentMethod,
        gatewayMeta: outcome.gatewayMeta,
      },
      error,
    });

    switch (compensation) {
      case 'REFUNDED':
        return {
          status: 'REJECTED',
          payment: null,
          failureReason: AUTO_REFUNDED_FAILURE_REASON,
        };
      case 'MANUAL_RECONCILIATION':
        return {
          status: 'REJECTED',
          payment: null,
          failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
        };
      case 'UNCHANGED':
        throw error;
      default:
        return assertNever(compensation);
    }
  }

  private async finalizeApproved(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    context: AttemptContext,
    outcome: Extract<GatewayChargeOutcome, { kind: 'SETTLED' }>,
  ): Promise<ApprovedPayment> {
    const billId = attempt.billId as string;
    const amount = attempt.amount as Prisma.Decimal;
    const tipDelta = attempt.tipAmount ?? new Prisma.Decimal(0);
    const providerReference =
      outcome.providerReference ?? attempt.providerReference ?? undefined;

    if (attempt.orderId) {
      return this.finalizeOrderApproved(
        tx,
        attempt,
        billId,
        amount,
        tipDelta,
        context.currency,
        providerReference,
        outcome,
      );
    }

    if (attempt.billSplitParticipantId) {
      return {
        payment: await this.finalizeSplitParticipantApproved(
          tx,
          attempt,
          billId,
          amount,
          tipDelta,
          context.currency,
          providerReference,
          outcome,
        ),
      };
    }

    return {
      payment: await this.finalizeBillApproved(
        tx,
        attempt,
        billId,
        amount,
        tipDelta,
        context.currency,
        providerReference,
        outcome,
      ),
    };
  }

  private async finalizeOrderApproved(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    billId: string,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    currency: string,
    providerReference: string | undefined,
    details: GatewayPaymentDetails,
  ): Promise<ApprovedPayment> {
    const orderId = attempt.orderId as string;
    await lockBill(tx, billId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { orderItems: true },
    });

    if (order && !PAYABLE_ORDER_STATUSES.includes(order.status)) {
      const paidByAnotherAttempt = await tx.paymentAttempt.findFirst({
        where: {
          orderId,
          status: PaymentAttemptStatus.SUCCEEDED,
          id: { not: attempt.id },
        },
        select: { id: true },
      });

      if (paidByAnotherAttempt) {
        throw new ConflictException({
          message: 'La orden ya fue pagada con otro intento de pago.',
          code: 'ORDER_ALREADY_PAID',
        });
      }
    }

    const payment = await this.finalizePaymentService.execute(tx, {
      attemptId: attempt.id,
      billId,
      amount,
      currency,
      provider: attempt.provider,
      providerReference,
      tipAmount: tipDelta,
      method: details.paymentMethod,
      source: PaymentSource.WEB_QR,
      gatewayMeta: details.gatewayMeta,
    });

    if (!order || !PAYABLE_ORDER_STATUSES.includes(order.status)) {
      this.logger.error(
        `El pago del intento ${attempt.id} se confirmo pero la orden ${orderId} ya no admite ruteo automatico. Requiere revision manual.`,
      );
      const billAfterPayment = await applyPaymentToBill(
        tx,
        billId,
        amount,
        tipDelta,
        undefined,
        { allowResolvedBill: true },
      );

      return {
        payment: mapPaymentResult(
          payment,
          billAfterPayment,
          order ? { orderId: order.id, status: order.status } : null,
        ),
      };
    }

    const chargeItems = order.orderItems.map((item) => ({
      orderItemId: item.id,
      name: item.nameSnapshot,
      price: item.priceSnapshot,
      quantity: item.quantity,
      preparationStationId: item.preparationStationId,
    }));

    await applyOrderChargeToBill(tx, billId, chargeItems);
    const billAfterPayment = await applyPaymentToBill(
      tx,
      billId,
      amount,
      tipDelta,
      undefined,
      { allowResolvedBill: true },
    );
    const ticketIds = await routeOrderToStations(
      tx,
      { id: order.id, branchId: order.branchId },
      chargeItems,
    );
    const updatedOrder = await tx.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.ROUTED },
    });

    return {
      payment: mapPaymentResult(payment, billAfterPayment, {
        orderId: updatedOrder.id,
        status: updatedOrder.status,
      }),
      routedOrder: { orderId: order.id, branchId: order.branchId },
      ticketIds,
    };
  }

  private async finalizeSplitParticipantApproved(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    billId: string,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    currency: string,
    providerReference: string | undefined,
    details: GatewayPaymentDetails,
  ): Promise<PaymentResultResponseDto> {
    const participantId = attempt.billSplitParticipantId as string;
    const participant = await tx.billSplitParticipant.findUnique({
      where: { id: participantId },
    });

    if (
      participant &&
      participant.paidAmount.gte(participant.allocatedAmount)
    ) {
      throw new ConflictException(PARTICIPANT_NOT_PAYABLE_BODY);
    }

    const payment = await this.finalizePaymentService.execute(tx, {
      attemptId: attempt.id,
      billId,
      billSplitParticipantId: participantId,
      amount,
      currency,
      provider: attempt.provider,
      providerReference,
      tipAmount: tipDelta,
      method: details.paymentMethod,
      source: PaymentSource.WEB_QR,
      gatewayMeta: details.gatewayMeta,
    });

    const billAfterPayment = await applyPaymentToBill(
      tx,
      billId,
      amount,
      tipDelta,
      undefined,
      { allowResolvedBill: true },
    );

    if (participant) {
      const allocationRemaining = amount.sub(tipDelta);
      const newPaidAmount = participant.paidAmount.add(allocationRemaining);
      const participantStatus = newPaidAmount.gte(participant.allocatedAmount)
        ? BillSplitParticipantStatus.PAID
        : BillSplitParticipantStatus.PARTIALLY_PAID;

      await tx.billSplitParticipant.update({
        where: { id: participantId },
        data: { paidAmount: newPaidAmount, status: participantStatus },
      });

      await updateBillSplitStatus(tx, participant.billSplitId);
    } else {
      this.logger.error(
        `El intento ${attempt.id} se confirmo pero el participante ${participantId} ya no existe. Requiere revision manual.`,
      );
    }

    return mapPaymentResult(payment, billAfterPayment, null);
  }

  private async finalizeBillApproved(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    billId: string,
    amount: Prisma.Decimal,
    tipDelta: Prisma.Decimal,
    currency: string,
    providerReference: string | undefined,
    details: GatewayPaymentDetails,
  ): Promise<PaymentResultResponseDto> {
    const payment = await this.finalizePaymentService.execute(tx, {
      attemptId: attempt.id,
      billId,
      amount,
      currency,
      provider: attempt.provider,
      providerReference,
      tipAmount: tipDelta,
      method: details.paymentMethod,
      source: PaymentSource.WEB_QR,
      gatewayMeta: details.gatewayMeta,
    });

    const billAfterPayment = await applyPaymentToBill(
      tx,
      billId,
      amount,
      tipDelta,
      undefined,
      { allowResolvedBill: true },
    );

    await reconcileBillSplit(tx, billId);

    return mapPaymentResult(payment, billAfterPayment, null);
  }

  private async failAttempt(
    tx: Prisma.TransactionClient,
    attempt: PaymentAttempt,
    failureReason: string,
    providerReference?: string,
  ): Promise<void> {
    await this.failPaymentService.execute(tx, {
      attemptId: attempt.id,
      providerReference: providerReference ?? attempt.providerReference,
      failureReason,
    });

    if (attempt.orderId) {
      await tx.order.updateMany({
        where: { id: attempt.orderId, status: { in: PAYABLE_ORDER_STATUSES } },
        data: { status: OrderStatus.PAYMENT_FAILED },
      });
      return;
    }

    if (attempt.billSplitParticipantId) {
      await tx.billSplitParticipant.updateMany({
        where: {
          id: attempt.billSplitParticipantId,
          status: { not: BillSplitParticipantStatus.PAID },
        },
        data: { status: BillSplitParticipantStatus.FAILED },
      });
    }
  }

  private toBillAfterPayment(bill: Bill): BillAfterPayment {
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

  private async resolveOrderSummary(
    attempt: PaymentAttempt,
  ): Promise<PaidOrderSummary | null> {
    if (!attempt.orderId) {
      return null;
    }

    const order = await this.prisma.order.findUnique({
      where: { id: attempt.orderId },
      select: { id: true, status: true },
    });

    return order ? { orderId: order.id, status: order.status } : null;
  }
}
