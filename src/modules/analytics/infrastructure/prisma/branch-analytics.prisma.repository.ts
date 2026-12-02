import { Injectable } from '@nestjs/common';
import { OrderStatus, TableSessionStatus, TableStatus } from '@prisma/client';
import { PrismaService } from '../../../../common/prisma/prisma.service';

export type OrdersByStatusRecord = {
  status: OrderStatus;
  count: number;
};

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
}
