import { Injectable } from '@nestjs/common';
import { PlatformFeeStatementStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  RESTAURANT_FEE_SUMMARY_PERIODS,
  type RestaurantFeeSummaryResponseDto,
} from '../presentation/http/dto/restaurant-insights.dto';
import { restaurantNotFoundError } from './restaurant-not-found.error';

@Injectable()
export class GetRestaurantFeeSummaryService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    restaurantId: string,
  ): Promise<RestaurantFeeSummaryResponseDto> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        feeStatements: {
          where: { status: { not: PlatformFeeStatementStatus.DRAFT } },
          orderBy: { periodMonth: 'desc' },
          take: RESTAURANT_FEE_SUMMARY_PERIODS,
          select: {
            periodMonth: true,
            netSales: true,
            carryOverIn: true,
            feeBps: true,
            feeAmount: true,
            status: true,
          },
        },
      },
    });

    if (!restaurant) {
      throw restaurantNotFoundError();
    }

    return {
      items: restaurant.feeStatements.map((statement) => ({
        period: statement.periodMonth.toISOString().slice(0, 7),
        netSales: statement.netSales.toFixed(2),
        carryOver: statement.carryOverIn.toFixed(2),
        feeBps: statement.feeBps,
        feeAmount: statement.feeAmount.toFixed(2),
        status: statement.status,
      })),
    };
  }
}
