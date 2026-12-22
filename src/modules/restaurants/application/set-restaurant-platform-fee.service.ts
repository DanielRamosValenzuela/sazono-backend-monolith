import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  currentFeePeriod,
  feeBpsForPeriod,
  nextFeePeriod,
  periodMonthDate,
} from '../../platform-billing/domain/fee-rate';
import type {
  RestaurantPlatformFeeResponseDto,
  SetRestaurantPlatformFeeDto,
} from '../presentation/http/dto/restaurant-platform-fee.dto';
import { restaurantNotFoundError } from './restaurant-not-found.error';

const percentLabel = (bps: number) => `${bps / 100}%`;

@Injectable()
export class SetRestaurantPlatformFeeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    restaurantId: string,
    dto: SetRestaurantPlatformFeeDto,
    platformAdminId: string,
  ): Promise<RestaurantPlatformFeeResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM restaurants WHERE id = ${restaurantId}::uuid FOR UPDATE`;

      const restaurant = await tx.restaurant.findUnique({
        where: { id: restaurantId },
        select: {
          platformFeeBps: true,
          timezone: true,
          feeRates: { select: { effectiveMonth: true, feeBps: true } },
        },
      });

      if (!restaurant) {
        throw restaurantNotFoundError();
      }

      const { platformFeeBps, feeRates, timezone } = restaurant;
      const current = currentFeePeriod(timezone);
      const next = nextFeePeriod(timezone);

      if (dto.effectiveMonth !== next) {
        throw new ConflictException({
          code: 'PLATFORM_FEE_MONTH_CHANGED',
          message:
            'Cambió el mes desde que abriste la página. Revisa la fecha e inténtalo de nuevo.',
        });
      }

      const currentBps = feeBpsForPeriod(current, platformFeeBps, feeRates);
      const nextBps = feeBpsForPeriod(next, platformFeeBps, feeRates);

      if (dto.feeBps === nextBps) {
        throw new BadRequestException({
          code: 'PLATFORM_FEE_UNCHANGED',
          message: 'Esa ya es la comisión que regirá el próximo mes.',
        });
      }

      const data = {
        feeBps: dto.feeBps,
        reason: dto.reason,
        createdByPlatformAdminId: platformAdminId,
      };

      await tx.platformFeeRate.upsert({
        where: {
          restaurantId_effectiveMonth: {
            restaurantId,
            effectiveMonth: periodMonthDate(next),
          },
        },
        create: {
          ...data,
          restaurantId,
          effectiveMonth: periodMonthDate(next),
        },
        update: data,
      });

      await this.audit.record(tx, {
        restaurantId,
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: platformAdminId,
        actorRole: null,
        action: 'RESTAURANT_UPDATED',
        entityType: 'Restaurant',
        entityId: restaurantId,
        reason: dto.reason,
        before: {
          platformFee: percentLabel(nextBps),
          platformFeeFrom: null,
          platformFeeReason: null,
        },
        after: {
          platformFee: percentLabel(dto.feeBps),
          platformFeeFrom: next,
          platformFeeReason: dto.reason,
        },
      });

      return {
        platformFeeBps: currentBps,
        platformFeeNextMonth: next,
        platformFeeScheduledBps: dto.feeBps === currentBps ? null : dto.feeBps,
      };
    });
  }
}
