import { Injectable } from '@nestjs/common';
import { OrderStatus, TableSessionStatus, TableStatus } from '@prisma/client';
import { BranchTimezoneService } from '../../../../common/branch-access/branch-timezone.service';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import type { BranchClock } from '../../../reports/application/report-types';

export type OrdersByStatusRecord = {
  status: OrderStatus;
  count: number;
};

@Injectable()
export class BranchAnalyticsPrismaRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchTimezone: BranchTimezoneService,
  ) {}

  findBranchClock(branchId: string): Promise<BranchClock | null> {
    return this.branchTimezone.findClock(branchId);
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
