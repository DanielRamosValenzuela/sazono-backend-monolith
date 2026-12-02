import { Injectable } from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { DEFAULT_BUSINESS_DAY_START_HOUR } from '../../../../common/time/restaurant-time';
import type { BranchClock } from '../../../reports/application/report-types';

export type OrdersByStatusRecord = {
  status: OrderStatus;
  count: number;
};

export type TopItemRecord = {
  name: string;
  quantity: number;
  amount: Prisma.Decimal | null;
};

const TOP_ITEMS_LIMIT = 5;

@Injectable()
export class BranchAnalyticsPrismaRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findBranchClock(branchId: string): Promise<BranchClock | null> {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        restaurant: { select: { timezone: true } },
        settings: { select: { businessDayStartHour: true } },
      },
    });

    if (!branch) {
      return null;
    }

    return {
      timeZone: branch.restaurant.timezone,
      businessDayStartHour:
        branch.settings?.businessDayStartHour ??
        DEFAULT_BUSINESS_DAY_START_HOUR,
    };
  }

  countTables(branchId: string): Promise<number> {
    return this.prisma.table.count({
      where: {
        branchId,
        isVirtual: false,
      },
    });
  }

  countOccupiedTables(branchId: string): Promise<number> {
    return this.prisma.table.count({
      where: {
        branchId,
        status: TableStatus.OCCUPIED,
        isVirtual: false,
      },
    });
  }

  countOpenSessions(branchId: string): Promise<number> {
    return this.prisma.tableSession.count({
      where: {
        branchId,
        status: TableSessionStatus.OPEN,
        isCounter: false,
      },
    });
  }

  async groupOrdersByStatusInRange(
    branchId: string,
    since: Date,
    until: Date,
  ): Promise<OrdersByStatusRecord[]> {
    const groups = await this.prisma.order.groupBy({
      by: ['status'],
      where: {
        branchId,
        createdAt: {
          gte: since,
          lte: until,
        },
      },
      _count: {
        _all: true,
      },
    });

    return groups.map((group) => ({
      status: group.status,
      count: group._count._all,
    }));
  }

  findTopItemsInRange(
    branchId: string,
    since: Date,
    until: Date,
  ): Promise<TopItemRecord[]> {
    return this.prisma.$queryRaw<TopItemRecord[]>`
      SELECT
        oi.name_snapshot AS name,
        SUM(oi.quantity)::int AS quantity,
        SUM(oi.price_snapshot * oi.quantity) AS amount
      FROM order_items oi
      INNER JOIN orders o ON o.id = oi.order_id
      WHERE o.branch_id = ${branchId}::uuid
        AND oi.status <> 'CANCELLED'
        AND oi.created_at >= ${since}
        AND oi.created_at <= ${until}
      GROUP BY oi.name_snapshot
      ORDER BY SUM(oi.price_snapshot * oi.quantity) DESC
      LIMIT ${TOP_ITEMS_LIMIT}
    `;
  }
}
