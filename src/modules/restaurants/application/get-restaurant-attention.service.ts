import { Injectable } from '@nestjs/common';
import { BranchStatus, OrderStatus, PaymentStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { GetBranchAttentionService } from '../../analytics/application/get-branch-attention.service';
import type { RestaurantAttentionResponseDto } from '../presentation/http/dto/restaurant-insights.dto';
import { restaurantNotFoundError } from './restaurant-not-found.error';

const latest = (dates: Array<Date | undefined>): string | null => {
  const times = dates.flatMap((date) => (date ? [date.getTime()] : []));

  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
};

@Injectable()
export class GetRestaurantAttentionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attention: GetBranchAttentionService,
  ) {}

  async execute(restaurantId: string): Promise<RestaurantAttentionResponseDto> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        branches: {
          where: { status: BranchStatus.ACTIVE },
          select: { id: true, name: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!restaurant) {
      throw restaurantNotFoundError();
    }

    const branches = await Promise.all(
      restaurant.branches.map(async (branch) => {
        const [items, order, payment] = await Promise.all([
          this.attention.loadCached(branch.id, restaurantId),
          this.prisma.order.findFirst({
            where: {
              branchId: branch.id,
              status: { not: OrderStatus.DRAFT },
            },
            orderBy: { createdAt: 'desc' },
            select: { createdAt: true },
          }),
          this.prisma.payment.findFirst({
            where: {
              status: PaymentStatus.PAID,
              paidAt: { not: null },
              bill: { branchId: branch.id },
            },
            orderBy: { paidAt: 'desc' },
            select: { paidAt: true },
          }),
        ]);

        return {
          branchId: branch.id,
          name: branch.name,
          items,
          orderAt: order?.createdAt,
          paidAt: payment?.paidAt ?? undefined,
        };
      }),
    );

    return {
      branches: branches.map(({ branchId, name, items }) => ({
        branchId,
        name,
        items,
      })),
      lastOrderAt: latest(branches.map((branch) => branch.orderAt)),
      lastPaidAt: latest(branches.map((branch) => branch.paidAt)),
    };
  }
}
