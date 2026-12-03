import { Injectable } from '@nestjs/common';
import { OrderItemStatus, OrderStatus, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import { COUNTER_TABLE_CODE } from '../../floor/domain/counter-table';
import { isAutoDeliveryDue } from '../domain/auto-delivery';
import type {
  BranchReadySummaryItemDto,
  ListBranchReadySummaryQueryDto,
} from '../presentation/http/dto/orders.dto';

@Injectable()
export class ListBranchReadySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly branchFloorSettings: BranchFloorSettingsService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListBranchReadySummaryQueryDto,
  ): Promise<BranchReadySummaryItemDto[]> {
    await this.branchAccessService.ensureAccess(authUser, query.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.WAITER,
      Role.CASHIER,
      Role.KITCHEN,
      Role.BAR,
    ]);

    const [floorSettings, readyOrders] = await Promise.all([
      this.branchFloorSettings.find(query.branchId),
      this.prisma.order.findMany({
        where: {
          branchId: query.branchId,
          OR: [
            { status: OrderStatus.READY },
            {
              status: OrderStatus.PARTIALLY_READY,
              orderItems: { some: { status: OrderItemStatus.READY } },
            },
          ],
          tableSession: {
            status: { in: ACTIVE_TABLE_SESSION_STATUSES },
          },
        },
        select: {
          id: true,
          status: true,
          tableSessionId: true,
          tableSession: {
            select: {
              tableId: true,
              openedByStaffUserId: true,
              assignedStaffUserId: true,
              isCounter: true,
              ticketNumber: true,
              customerLabel: true,
              table: {
                select: { code: true },
              },
            },
          },
          stationTickets: {
            select: { completedAt: true },
          },
        },
      }),
    ]);
    const {
      autoDeliverAfterMinutes,
      tableAssignmentEnabled: isTableAssignmentEnabled,
      partialDeliveryEnabled: isPartialDeliveryEnabled,
    } = floorSettings;
    const now = Date.now();

    const bySession = new Map<string, BranchReadySummaryItemDto>();

    for (const order of readyOrders) {
      if (
        order.status === OrderStatus.PARTIALLY_READY &&
        !isPartialDeliveryEnabled
      ) {
        continue;
      }

      if (
        order.status === OrderStatus.READY &&
        isAutoDeliveryDue({
          isCounter: order.tableSession.isCounter,
          autoDeliverAfterMinutes,
          tickets: order.stationTickets,
          now,
        })
      ) {
        continue;
      }

      const existing = bySession.get(order.tableSessionId);

      if (existing) {
        existing.readyUndeliveredCount += 1;
        continue;
      }

      bySession.set(order.tableSessionId, {
        tableSessionId: order.tableSessionId,
        tableId: order.tableSession.tableId,
        tableCode: order.tableSession.isCounter
          ? COUNTER_TABLE_CODE
          : order.tableSession.table.code,
        isCounter: order.tableSession.isCounter,
        ticketNumber: order.tableSession.ticketNumber,
        customerLabel: order.tableSession.customerLabel,
        openedByStaffUserId: order.tableSession.openedByStaffUserId,
        assignedStaffUserId: isTableAssignmentEnabled
          ? order.tableSession.assignedStaffUserId
          : null,
        readyUndeliveredCount: 1,
      });
    }

    return [...bySession.values()];
  }
}
