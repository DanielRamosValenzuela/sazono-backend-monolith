import { ConflictException, Injectable } from '@nestjs/common';
import { Role, type PaymentGatewayProvider } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { assertRestaurantOwner } from '../../../common/branch-access/restaurant-owner';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';
import { mapPaymentAccountToStatusResponse } from './payment-account-mapper';
import type { PaymentAccountStatusResponseDto } from '../presentation/http/dto/payment-accounts.dto';

@Injectable()
export class PausePaymentAccountService {
  constructor(
    private readonly branchAccessService: BranchAccessService,
    private readonly restaurantPaymentAccountRepository: RestaurantPaymentAccountRepository,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    provider: PaymentGatewayProvider,
  ): Promise<PaymentAccountStatusResponseDto> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    assertRestaurantOwner(context, 'pausar una pasarela de pago');

    const pausedCount = await this.restaurantPaymentAccountRepository.pause(
      context.restaurantId,
      provider,
    );

    if (pausedCount === 0) {
      throw new ConflictException(
        'La cuenta indicada no esta conectada, no se puede pausar.',
      );
    }

    await this.auditService.record(null, {
      restaurantId: context.restaurantId,
      branchId: null,
      actorStaffUserId: context.staffUserId,
      actorRole: Role.ADMIN,
      action: 'PAYMENT_ACCOUNT_PAUSED',
      entityType: 'PaymentAccount',
      entityId: provider,
      after: { provider: provider },
    });

    const account =
      await this.restaurantPaymentAccountRepository.findByRestaurantAndProvider(
        context.restaurantId,
        provider,
      );

    if (!account) {
      throw new ConflictException({
        code: 'PAYMENT_ACCOUNT_CHANGED',
        message: 'La cuenta indicada ya no existe.',
      });
    }

    return mapPaymentAccountToStatusResponse(account);
  }
}
