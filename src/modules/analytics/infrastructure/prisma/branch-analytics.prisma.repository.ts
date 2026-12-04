import { Injectable } from '@nestjs/common';
import {
  BranchStatus,
  OrderStatus,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { BranchTimezoneService } from '../../../../common/branch-access/branch-timezone.service';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { DEFAULT_BUSINESS_DAY_START_HOUR } from '../../../../common/time/restaurant-time';
import type { BranchClock } from '../../../reports/application/report-types';

export type OrdersByStatusRecord = {
  status: OrderStatus;
  count: number;
};

export type ActiveBranchClock = {
  id: string;
  name: string;
  clock: BranchClock;
};

export type TableCounts = { total: number; occupied: number };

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

  async findActiveBranchClocks(
    restaurantId: string,
    ids: string[],
  ): Promise<ActiveBranchClock[]> {
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: ids }, restaurantId, status: BranchStatus.ACTIVE },
      select: {
        id: true,
        name: true,
        restaurant: { select: { timezone: true } },
        settings: { select: { businessDayStartHour: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    return branches.map((branch) => ({
      id: branch.id,
      name: branch.name,
      clock: {
        timeZone: branch.restaurant.timezone,
        businessDayStartHour:
          branch.settings?.businessDayStartHour ??
          DEFAULT_BUSINESS_DAY_START_HOUR,
      },
    }));
  }

  async tableCountsByBranch(ids: string[]): Promise<Map<string, TableCounts>> {
    const groups = await this.prisma.table.groupBy({
      by: ['branchId', 'status'],
      where: { branchId: { in: ids }, isVirtual: false },
      _count: { _all: true },
    });
    const counts = new Map<string, TableCounts>();

    for (const group of groups) {
      const entry = counts.get(group.branchId) ?? { total: 0, occupied: 0 };

      entry.total += group._count._all;

      if (group.status === TableStatus.OCCUPIED) {
        entry.occupied += group._count._all;
      }

      counts.set(group.branchId, entry);
    }

    return counts;
  }

  async openSessionsByBranch(ids: string[]): Promise<Map<string, number>> {
    const groups = await this.prisma.tableSession.groupBy({
      by: ['branchId'],
      where: {
        branchId: { in: ids },
        status: TableSessionStatus.OPEN,
        isCounter: false,
      },
      _count: { _all: true },
    });

    return new Map(groups.map((group) => [group.branchId, group._count._all]));
  }
}
