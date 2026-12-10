import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { PaymentAttempt } from '@prisma/client';
import {
  OrderStatus,
  PaymentAttemptStatus,
  PaymentGatewayProvider,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { ReconcileMercadoPagoRefundsService } from './reconcile-mercado-pago-refunds.service';
import { applyPaymentToBill } from './apply-payment-to-bill';
import { ConfirmRedirectPaymentService } from './confirm-redirect-payment.service';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import {
  PAYMENT_GATEWAY_RESOLVER,
  type PaymentGatewayResolverPort,
} from './ports/payment-gateway-resolver.port';
import type {
  GatewayCredentials,
  GatewayPaymentSnapshot,
  PaymentGatewayPort,
} from './ports/payment-gateway.port';
import { MERCADOPAGO_PROVIDER_NAME } from '../domain/mercado-pago-status';
import { MercadoPagoConfigService } from '../infrastructure/mercado-pago/mercado-pago-config.service';
import { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';
import {
  readWebhookDataId,
  readWebhookEventId,
  readWebhookType,
  readWebhookUserId,
  type MercadoPagoWebhookNotification,
} from '../infrastructure/mercado-pago/mercado-pago-webhook-payload';

export type HandleMercadoPagoWebhookInput = {
  body: MercadoPagoWebhookNotification;
  dataId: string | undefined;
};

export type HandleMercadoPagoWebhookStatus =
  'DUPLICATE' | 'IGNORED' | 'PROCESSED' | 'DEFERRED' | 'MISMATCH';

export type WebhookMismatch =
  'RESTAURANT' | 'AMOUNT' | 'CURRENCY' | 'EXTERNAL_REFERENCE';

export const PAYMENT_WEBHOOK_MISMATCH_ACTION = 'PAYMENT_WEBHOOK_MISMATCH';

export type HandleMercadoPagoWebhookResult = {
  status: HandleMercadoPagoWebhookStatus;
};

const MERCADOPAGO_PAYMENT_EVENT_TYPES = new Set(['payment', 'order', 'orders']);
const NO_REAL_CHARGE_TIP_DELTA = new Prisma.Decimal(0);
const DEFERRED_RETRY_AFTER_MS = 60 * 1000;
const WEBHOOK_REJECTED_FAILURE_REASON =
  'El pago fue rechazado por Mercado Pago (confirmado via webhook).';

type AttemptContext = {
  attempt: PaymentAttempt;
  restaurantId: string;
  currency: string;
};

type Correlation = {
  context: AttemptContext;
  gateway: PaymentGatewayPort;
  credentials: GatewayCredentials;
  accountRestaurantId: string;
  snapshot?: GatewayPaymentSnapshot;
};

const AMOUNT_DECIMAL_PLACES = 2;

function amountMatches(
  expected: Prisma.Decimal | null,
  received: string | undefined,
): boolean {
  if (expected === null) {
    return true;
  }

  if (received === undefined || received.trim() === '') {
    return false;
  }

  try {
    return new Prisma.Decimal(received)
      .toDecimalPlaces(AMOUNT_DECIMAL_PLACES)
      .equals(expected.toDecimalPlaces(AMOUNT_DECIMAL_PLACES));
  } catch {
    return false;
  }
}

export function findWebhookMismatches(
  correlation: Pick<Correlation, 'context' | 'accountRestaurantId'>,
  snapshot: GatewayPaymentSnapshot,
): WebhookMismatch[] {
  const { attempt, currency, restaurantId } = correlation.context;
  const mismatches: WebhookMismatch[] = [];

  if (correlation.accountRestaurantId !== restaurantId) {
    mismatches.push('RESTAURANT');
  }

  if (!amountMatches(attempt.amount, snapshot.amount)) {
    mismatches.push('AMOUNT');
  }

  if (snapshot.currency?.trim().toUpperCase() !== currency.toUpperCase()) {
    mismatches.push('CURRENCY');
  }

  if (snapshot.externalReference !== attempt.id) {
    mismatches.push('EXTERNAL_REFERENCE');
  }

  return mismatches;
}

@Injectable()
export class HandleMercadoPagoWebhookService {
  private readonly logger = new Logger(HandleMercadoPagoWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY_RESOLVER)
    private readonly paymentGatewayResolver: PaymentGatewayResolverPort,
    private readonly restaurantPaymentAccountRepository: RestaurantPaymentAccountRepository,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
    private readonly confirmRedirectPaymentService: ConfirmRedirectPaymentService,
    private readonly mercadoPagoConfig: MercadoPagoConfigService,
    private readonly reconcileMercadoPagoRefundsService: ReconcileMercadoPagoRefundsService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    input: HandleMercadoPagoWebhookInput,
  ): Promise<HandleMercadoPagoWebhookResult> {
    const eventId = readWebhookEventId(input.body);

    if (!eventId) {
      this.logger.warn(
        'Notificacion de Mercado Pago descartada: no trae un id valido en el body.',
      );
      return { status: 'IGNORED' };
    }

    const eventType = readWebhookType(input.body);
    const resourceId = input.dataId ?? readWebhookDataId(input.body);

    const event = await this.claimEvent(
      eventId,
      eventType,
      resourceId,
      input.body,
    );

    if (!event) {
      return { status: 'DUPLICATE' };
    }

    if (!MERCADOPAGO_PAYMENT_EVENT_TYPES.has(eventType)) {
      await this.markProcessed(event.id);
      return { status: 'IGNORED' };
    }

    if (!resourceId) {
      await this.markProcessed(
        event.id,
        'La notificacion no trae data.id, no se puede correlacionar.',
      );
      return { status: 'DEFERRED' };
    }

    try {
      const correlation = await this.correlate(resourceId, input.body);

      if (!correlation) {
        await this.markProcessed(
          event.id,
          'No fue posible correlacionar la notificacion con un intento de pago conocido.',
        );
        return { status: 'DEFERRED' };
      }

      const snapshot =
        correlation.snapshot ??
        (await correlation.gateway.getPayment(
          resourceId,
          correlation.credentials,
        ));

      if (!snapshot) {
        await this.markProcessed(
          event.id,
          'No fue posible reconsultar el pago en Mercado Pago.',
        );
        return { status: 'DEFERRED' };
      }

      const mismatches = findWebhookMismatches(correlation, snapshot);

      if (mismatches.length > 0) {
        await this.rejectMismatch(
          event.id,
          eventId,
          correlation,
          snapshot,
          mismatches,
        );
        return { status: 'MISMATCH' };
      }

      await this.applySnapshot(correlation.context, snapshot);
      await this.markProcessed(event.id);
      return { status: 'PROCESSED' };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Error desconocido al procesar la notificacion de Mercado Pago.';
      this.logger.error(
        `Fallo procesando el webhook ${event.id} (eventId=${eventId}): ${message}`,
      );
      await this.markProcessed(event.id, message);
      return { status: 'DEFERRED' };
    }
  }

  private async claimEvent(
    eventId: string,
    eventType: string,
    resourceId: string | null,
    body: MercadoPagoWebhookNotification,
  ): Promise<{ id: string } | null> {
    try {
      return await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: MERCADOPAGO_PROVIDER_NAME,
          eventId,
          eventType,
          resourceId,
          signatureValid: true,
          payload: body as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )) {
        throw error;
      }
    }

    const existing = await this.prisma.paymentWebhookEvent.findUnique({
      where: {
        provider_eventId: { provider: MERCADOPAGO_PROVIDER_NAME, eventId },
      },
    });

    if (
      !existing ||
      !existing.processError ||
      !existing.processedAt ||
      Date.now() - existing.processedAt.getTime() < DEFERRED_RETRY_AFTER_MS
    ) {
      return null;
    }

    const claimed = await this.prisma.paymentWebhookEvent.updateMany({
      where: {
        id: existing.id,
        processedAt: existing.processedAt,
        processError: { not: null },
      },
      data: { processedAt: new Date() },
    });

    return claimed.count === 1 ? existing : null;
  }

  private async correlate(
    resourceId: string,
    body: MercadoPagoWebhookNotification,
  ): Promise<Correlation | null> {
    const attemptByReference = await this.prisma.paymentAttempt.findFirst({
      where: {
        provider: MERCADOPAGO_PROVIDER_NAME,
        providerReference: resourceId,
      },
    });

    if (attemptByReference) {
      const context = await this.resolveAttemptContext(attemptByReference);

      if (!context) {
        return null;
      }

      const resolvedGateway = await this.resolveMercadoPagoGateway(
        context.restaurantId,
      );

      if (!resolvedGateway) {
        return null;
      }

      return {
        context,
        gateway: resolvedGateway.gateway,
        credentials: resolvedGateway.credentials,
        accountRestaurantId: context.restaurantId,
      };
    }

    return this.correlateByExternalAccount(resourceId, body);
  }

  private async rejectMismatch(
    webhookEventRowId: string,
    eventId: string,
    correlation: Correlation,
    snapshot: GatewayPaymentSnapshot,
    mismatches: WebhookMismatch[],
  ): Promise<void> {
    const { attempt, currency, restaurantId } = correlation.context;
    const reasons = mismatches.join(', ');

    this.logger.warn(
      `webhook_mismatch: la notificacion ${eventId} de Mercado Pago no coincide con el intento ${attempt.id} (${reasons}); cuenta del restaurante ${correlation.accountRestaurantId}, intento del restaurante ${restaurantId}. No se aplico.`,
    );

    await this.auditService.record(null, {
      restaurantId,
      branchId: null,
      actorStaffUserId: null,
      actorRole: null,
      action: PAYMENT_WEBHOOK_MISMATCH_ACTION,
      entityType: 'PaymentAttempt',
      entityId: attempt.id,
      after: {
        provider: MERCADOPAGO_PROVIDER_NAME,
        mismatches,
        expectedAmount: attempt.amount?.toString() ?? null,
        receivedAmount: snapshot.amount?.slice(0, 32) ?? null,
        expectedCurrency: currency,
        receivedCurrency: snapshot.currency?.slice(0, 8) ?? null,
        outcome: snapshot.outcome,
      },
    });

    await this.markProcessed(
      webhookEventRowId,
      `Discrepancia de seguridad (${reasons}): la notificacion no coincide con el intento; no se aplico.`,
    );
  }

  private async resolveMercadoPagoGateway(restaurantId: string): Promise<{
    gateway: PaymentGatewayPort;
    credentials: GatewayCredentials;
  } | null> {
    const availableGateways =
      await this.paymentGatewayResolver.resolveAvailable(restaurantId);
    const resolvedGateway = availableGateways.find(
      (candidate) => candidate.provider === PaymentGatewayProvider.MERCADO_PAGO,
    );

    return resolvedGateway
      ? {
          gateway: resolvedGateway.gateway,
          credentials: resolvedGateway.credentials,
        }
      : null;
  }

  private async correlateByExternalAccount(
    resourceId: string,
    body: MercadoPagoWebhookNotification,
  ): Promise<Correlation | null> {
    const externalAccountId = readWebhookUserId(body);

    if (!externalAccountId) {
      return null;
    }

    const account =
      await this.restaurantPaymentAccountRepository.findByExternalAccountId(
        externalAccountId,
      );

    if (!account) {
      return null;
    }

    const resolvedGateway = await this.resolveMercadoPagoGateway(
      account.restaurantId,
    );

    if (!resolvedGateway) {
      return null;
    }

    const snapshot = await resolvedGateway.gateway.getPayment(
      resourceId,
      resolvedGateway.credentials,
    );

    if (!snapshot?.externalReference) {
      return null;
    }

    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { id: snapshot.externalReference },
    });

    if (!attempt) {
      return null;
    }

    const context = await this.resolveAttemptContext(attempt);

    if (!context) {
      return null;
    }

    return {
      context,
      gateway: resolvedGateway.gateway,
      credentials: resolvedGateway.credentials,
      accountRestaurantId: account.restaurantId,
      snapshot,
    };
  }

  private async resolveAttemptContext(
    attempt: PaymentAttempt,
  ): Promise<AttemptContext | null> {
    if (attempt.billId) {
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
        attempt,
        restaurantId: bill.branch.restaurantId,
        currency: bill.branch.restaurant.currency,
      };
    }

    if (attempt.orderId) {
      const order = await this.prisma.order.findUnique({
        where: { id: attempt.orderId },
        select: {
          billId: true,
          branch: {
            select: {
              restaurantId: true,
              restaurant: { select: { currency: true } },
            },
          },
        },
      });

      if (!order) {
        return null;
      }

      return {
        attempt: { ...attempt, billId: attempt.billId ?? order.billId },
        restaurantId: order.branch.restaurantId,
        currency: order.branch.restaurant.currency,
      };
    }

    return null;
  }

  private async applySnapshot(
    context: AttemptContext,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<void> {
    await this.reconcileMercadoPagoRefundsService.execute(snapshot);

    if (
      context.attempt.status !== PaymentAttemptStatus.PENDING ||
      snapshot.outcome === 'PENDING'
    ) {
      await this.recordProviderStatus(context.attempt.id, snapshot);
      return;
    }

    if (this.mercadoPagoConfig.apiMode === 'orders') {
      await this.settleOrderSnapshot(context, snapshot);
      return;
    }

    if (snapshot.outcome === 'APPROVED') {
      await this.finalizeFromWebhook(context, snapshot);
      return;
    }

    await this.failFromWebhook(context, snapshot);
  }

  private async settleOrderSnapshot(
    context: AttemptContext,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<void> {
    try {
      await this.confirmRedirectPaymentService.applySnapshotOutcome(
        { ...context.attempt, provider: MERCADOPAGO_PROVIDER_NAME },
        snapshot,
      );
    } catch (error) {
      if (error instanceof ConflictException) {
        this.logger.warn(
          `El intento ${context.attempt.id} ya fue resuelto por otro proceso; el webhook no lo aplica de nuevo.`,
        );
        return;
      }

      throw error;
    }

    await this.recordProviderStatus(context.attempt.id, snapshot);
  }

  private async finalizeFromWebhook(
    context: AttemptContext,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<void> {
    const { attempt, currency } = context;

    if (!attempt.billId || attempt.amount === null) {
      await this.recordProviderStatus(attempt.id, snapshot);
      this.logger.warn(
        `Webhook de Mercado Pago aprobo el intento ${attempt.id} pero falta billId o amount para reconciliar el saldo automaticamente. Requiere revision manual.`,
      );
      return;
    }

    const billId = attempt.billId;
    const amount = attempt.amount;

    await this.prisma.$transaction(async (tx) => {
      await this.finalizePaymentService.execute(tx, {
        attemptId: attempt.id,
        billId,
        amount,
        currency,
        provider: MERCADOPAGO_PROVIDER_NAME,
        providerReference:
          snapshot.providerReference ?? attempt.providerReference,
        tipAmount: attempt.tipAmount ?? undefined,
        method: snapshot.paymentMethod,
        source: PaymentSource.WEB_QR,
        gatewayMeta: snapshot.gatewayMeta,
      });

      await applyPaymentToBill(
        tx,
        billId,
        amount,
        NO_REAL_CHARGE_TIP_DELTA,
        undefined,
        { allowResolvedBill: true },
      );
    });

    this.logger.warn(
      `Webhook de Mercado Pago reconcilio el intento ${attempt.id}: seguia PENDING localmente y Mercado Pago lo reporta aprobado. Revisar si quedan pasos posteriores (ruteo a cocina o split) por aplicar manualmente.`,
    );
  }

  private async failFromWebhook(
    context: AttemptContext,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<void> {
    const { attempt } = context;

    await this.prisma.$transaction(async (tx) => {
      await this.failPaymentService.execute(tx, {
        attemptId: attempt.id,
        providerReference:
          snapshot.providerReference ?? attempt.providerReference,
        failureReason: WEBHOOK_REJECTED_FAILURE_REASON,
      });

      if (attempt.orderId) {
        await tx.order.updateMany({
          where: {
            id: attempt.orderId,
            status: {
              in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
            },
          },
          data: {
            status: OrderStatus.PAYMENT_FAILED,
          },
        });
      }
    });
  }

  private async recordProviderStatus(
    attemptId: string,
    snapshot: GatewayPaymentSnapshot,
  ): Promise<void> {
    await this.prisma.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        providerStatus: snapshot.rawStatus,
        providerStatusDetail: snapshot.rawStatusDetail ?? null,
      },
    });
  }

  private async markProcessed(
    eventId: string,
    processError?: string,
  ): Promise<void> {
    await this.prisma.paymentWebhookEvent.update({
      where: { id: eventId },
      data: {
        processedAt: new Date(),
        processError: processError ?? null,
      },
    });
  }
}
