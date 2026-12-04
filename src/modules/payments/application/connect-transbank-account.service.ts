import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PaymentGatewayProvider, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { assertRestaurantOwner } from '../../../common/branch-access/restaurant-owner';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';
import { TransbankConfigService } from '../infrastructure/transbank/transbank-config.service';
import { mapPaymentAccountToStatusResponse } from './payment-account-mapper';
import type {
  ConnectTransbankAccountDto,
  PaymentAccountStatusResponseDto,
} from '../presentation/http/dto/payment-accounts.dto';

@Injectable()
export class ConnectTransbankAccountService {
  constructor(
    private readonly branchAccessService: BranchAccessService,
    private readonly restaurantPaymentAccountRepository: RestaurantPaymentAccountRepository,
    private readonly transbankConfig: TransbankConfigService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    dto: ConnectTransbankAccountDto,
  ): Promise<PaymentAccountStatusResponseDto> {
    if (!this.transbankConfig.isEnabled) {
      throw new ServiceUnavailableException(
        'Transbank Webpay no esta habilitado en este ambiente.',
      );
    }

    const context = await this.branchAccessService.getStaffContext(authUser);

    assertRestaurantOwner(context, 'conectar una pasarela de pago');

    const environment = dto.environment ?? this.transbankConfig.environment;
    const account =
      await this.restaurantPaymentAccountRepository.upsertManualConnection(
        context.restaurantId,
        PaymentGatewayProvider.TRANSBANK,
        {
          environment,
          childCommerceCode: dto.childCommerceCode,
        },
      );

    await this.auditService.record(null, {
      restaurantId: context.restaurantId,
      branchId: null,
      actorStaffUserId: context.staffUserId,
      actorRole: Role.ADMIN,
      action: 'PAYMENT_ACCOUNT_CONNECTED',
      entityType: 'PaymentAccount',
      entityId: PaymentGatewayProvider.TRANSBANK,
      after: {
        provider: PaymentGatewayProvider.TRANSBANK,
        environment,
        childCommerceCode: dto.childCommerceCode,
      },
    });

    return mapPaymentAccountToStatusResponse(account);
  }
}
