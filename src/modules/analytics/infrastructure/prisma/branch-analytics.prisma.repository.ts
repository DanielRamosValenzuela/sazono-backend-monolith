import { Injectable } from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { SOLD_ORDER_STATUSES } from '../../../reports/application/report-types';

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

  async findBranchTimezone(branchId: string): Promise<string | null> {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { restaurant: { select: { timezone: true } } },
    });

    return branch?.restaurant.timezone ?? null;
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
    return this.prisma.$queryRaw<TopItemRecord[]>(Prisma.sql`
      SELECT
        oi.name_snapshot AS name,
        SUM(oi.quantity)::int AS quantity,
        SUM(oi.price_snapshot * oi.quantity - COALESCE(bi.discount_amount, 0)) AS amount
      FROM order_items oi
      INNER JOIN orders o ON o.id = oi.order_id
      LEFT JOIN bill_items bi
        ON bi.order_item_id = oi.id AND bi.bill_id = o.bill_id AND bi.status::text = 'OPEN'
      WHERE o.branch_id = ${branchId}::uuid
        AND oi.status <> 'CANCELLED'
        AND o.status::text IN (${Prisma.join(SOLD_ORDER_STATUSES)})
        AND EXISTS (
          SELECT 1
          FROM payments p
          WHERE p.bill_id = o.bill_id AND p.status = 'PAID'
        )
        AND oi.created_at >= ${since}
        AND oi.created_at <= ${until}
      GROUP BY oi.name_snapshot
      ORDER BY SUM(oi.price_snapshot * oi.quantity - COALESCE(bi.discount_amount, 0)) DESC
      LIMIT ${TOP_ITEMS_LIMIT}
    `);
  }
}
