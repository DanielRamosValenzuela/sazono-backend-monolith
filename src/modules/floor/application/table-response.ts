import type { Table, TableSession } from '@prisma/client';
import type { TableResponseDto } from '../presentation/http/dto/floor.dto';

export function toTableResponse(
  table: Table,
  activeSession: TableSession | null,
): TableResponseDto {
  return {
    tableId: table.id,
    branchId: table.branchId,
    code: table.code,
    name: table.name,
    capacity: table.capacity,
    status: table.status,
    qrToken: table.qrToken,
    zoneId: table.zoneId,
    currentSession: activeSession
      ? {
          tableSessionId: activeSession.id,
          status: activeSession.status,
          openedBySource: activeSession.openedBySource,
          openedAt: activeSession.openedAt.toISOString(),
          assignedStaffUserId: activeSession.assignedStaffUserId,
          guestCount: activeSession.guestCount,
        }
      : null,
  };
}
