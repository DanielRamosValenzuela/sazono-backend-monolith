import { Injectable, Logger } from '@nestjs/common';
import { PaymentGatewayProvider, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { MercadoPagoOAuthClient } from '../infrastructure/mercado-pago/mercado-pago-oauth.client';
import { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';

export type CompletePaymentAccountConnectionQuery = {
  state?: string;
  code?: string;
  error?: string;
};

export type CompletePaymentAccountConnectionResult = 'connected' | 'error';

@Injectable()
export class CompletePaymentAccountConnectionService {
  private readonly logger = new Logger(
    CompletePaymentAccountConnectionService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly oauthClient: MercadoPagoOAuthClient,
    private readonly restaurantPaymentAccountRepository: RestaurantPaymentAccountRepository,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    query: CompletePaymentAccountConnectionQuery,
  ): Promise<CompletePaymentAccountConnectionResult> {
    if (query.error || !query.state || !query.code) {
      return 'error';
    }

    const oauthState = await this.prisma.paymentOAuthState.findUnique({
      where: {
        state: query.state,
      },
    });

    if (
      !oauthState ||
      oauthState.consumedAt ||
      oauthState.expiresAt.getTime() < Date.now()
    ) {
      return 'error';
    }

    const consumed = await this.prisma.paymentOAuthState.updateMany({
      where: {
        id: oauthState.id,
        consumedAt: null,
      },
      data: {
        consumedAt: new Date(),
      },
    });

    if (consumed.count === 0) {
      return 'error';
    }

    try {
      const tokens = await this.oauthClient.exchangeAuthorizationCode(
        query.code,
        oauthState.codeVerifier ?? undefined,
      );

      await this.restaurantPaymentAccountRepository.upsertFromOAuthTokens(
        oauthState.restaurantId,
        tokens,
      );

      await this.recordConnection(
        oauthState.restaurantId,
        oauthState.createdByStaffUserId,
        tokens.userId !== undefined ? String(tokens.userId) : null,
        tokens.liveMode,
      );

      return 'connected';
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Error desconocido al conectar Mercado Pago.';

      await this.restaurantPaymentAccountRepository.markError(
        oauthState.restaurantId,
        message,
      );

      return 'error';
    }
  }

  private async recordConnection(
    restaurantId: string,
    staffUserId: string,
    externalAccountId: string | null,
    liveMode: boolean | undefined,
  ): Promise<void> {
    try {
      await this.auditService.record(null, {
        restaurantId,
        branchId: null,
        actorStaffUserId: staffUserId,
        actorRole: Role.ADMIN,
        action: 'PAYMENT_ACCOUNT_CONNECTED',
        entityType: 'PaymentAccount',
        entityId: PaymentGatewayProvider.MERCADO_PAGO,
        after: {
          provider: PaymentGatewayProvider.MERCADO_PAGO,
          externalAccountId,
          liveMode: liveMode ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar la conexión de Mercado Pago del restaurante ${restaurantId}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
