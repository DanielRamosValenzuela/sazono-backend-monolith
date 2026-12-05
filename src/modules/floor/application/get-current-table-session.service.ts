import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import { loadAssignedStaffNames } from './assigned-staff-names';
import type { TableSessionResponseDto } from '../presentation/http/dto/floor.dto';

@Injectable()
export class GetCurrentTableSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly branchFloorSettings: BranchFloorSettingsService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableId: string,
  ): Promise<TableSessionResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        id: tableId,
      },
    });

    if (!table) {
      throw new NotFoundException({
        message: 'La mesa indicada no existe.',
        code: 'TABLE_NOT_FOUND',
      });
    }

    if (table.isVirtual) {
      throw new BadRequestException(
        'La mesa virtual no tiene una sesion de mesa unica.',
      );
    }

    await this.branchAccessService.ensureAccess(authUser, table.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.WAITER,
      Role.CASHIER,
    ]);

    const { tableAssignmentEnabled: isTableAssignmentEnabled } =
      await this.branchFloorSettings.find(table.branchId);

    const currentSession = await this.prisma.tableSession.findFirst({
      where: {
        tableId,
        status: {
          in: ACTIVE_TABLE_SESSION_STATUSES,
        },
      },
      orderBy: {
        openedAt: 'desc',
      },
    });

    if (!currentSession) {
      throw new BadRequestException(
        'La mesa no tiene una sesion activa para retomar.',
      );
    }

    const staffNames = isTableAssignmentEnabled
      ? await loadAssignedStaffNames(this.prisma, table.branchId, [
          currentSession.assignedStaffUserId,
        ])
      : new Map<string, string>();

    return {
      tableSessionId: currentSession.id,
      tableId: currentSession.tableId,
      branchId: currentSession.branchId,
      status: currentSession.status,
      openedBySource: currentSession.openedBySource,
      openedAt: currentSession.openedAt.toISOString(),
      closeReason: currentSession.closeReason,
      closedAt: currentSession.closedAt?.toISOString() ?? null,
      assignedStaffUserId: isTableAssignmentEnabled
        ? currentSession.assignedStaffUserId
        : null,
      assignedStaffName:
        staffNames.get(currentSession.assignedStaffUserId ?? '') ?? null,
      guestCount: currentSession.guestCount,
    };
  }
}
