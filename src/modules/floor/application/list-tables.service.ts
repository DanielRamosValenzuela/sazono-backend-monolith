import { Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  ListTablesQueryDto,
  TableResponseDto,
} from '../presentation/http/dto/floor.dto';

@Injectable()
export class ListTablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: ListTablesQueryDto,
  ): Promise<TableResponseDto[]> {
    await this.branchAccessService.ensureAccess(authUser, query.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.WAITER,
      Role.CASHIER,
      Role.KITCHEN,
    ]);

    const [branchSettings, tables] = await Promise.all([
      this.prisma.branchSettings.findUnique({
        where: {
          branchId: query.branchId,
        },
        select: {
          tableAssignmentEnabled: true,
        },
      }),
      this.prisma.table.findMany({
        where: {
          branchId: query.branchId,
          isVirtual: false,
        },
        include: {
          tableSessions: {
            where: {
              status: {
                in: ACTIVE_TABLE_SESSION_STATUSES,
              },
            },
            orderBy: {
              openedAt: 'desc',
            },
            take: 1,
          },
        },
        orderBy: [{ code: 'asc' }, { name: 'asc' }],
      }),
    ]);
    const isTableAssignmentEnabled =
      branchSettings?.tableAssignmentEnabled ?? false;

    return tables.map((table) => ({
      tableId: table.id,
      branchId: table.branchId,
      code: table.code,
      name: table.name,
      capacity: table.capacity,
      status: table.status,
      qrToken: table.qrToken,
      zoneId: table.zoneId,
      currentSession: table.tableSessions[0]
        ? {
            tableSessionId: table.tableSessions[0].id,
            status: table.tableSessions[0].status,
            openedBySource: table.tableSessions[0].openedBySource,
            openedAt: table.tableSessions[0].openedAt.toISOString(),
            assignedStaffUserId: isTableAssignmentEnabled
              ? table.tableSessions[0].assignedStaffUserId
              : null,
            guestCount: table.tableSessions[0].guestCount,
          }
        : null,
    }));
  }
}
