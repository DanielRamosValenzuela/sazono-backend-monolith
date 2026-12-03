import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import type { TableResponseDto } from '../presentation/http/dto/floor.dto';
import { toTableResponse } from './table-response';

@Injectable()
export class RotateTableQrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableId: string,
  ): Promise<TableResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: { id: tableId },
    });

    if (!table) {
      throw new NotFoundException({
        message: 'La mesa indicada no existe.',
        code: 'TABLE_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      table.branchId,
      [Role.ADMIN],
    );

    if (table.isVirtual) {
      throw new BadRequestException({
        message: 'La mesa virtual no tiene código QR.',
        code: 'TABLE_VIRTUAL',
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const rotated = await tx.table.update({
        where: { id: table.id },
        data: { qrToken: randomUUID() },
        include: {
          tableSessions: {
            where: { status: { in: ACTIVE_TABLE_SESSION_STATUSES } },
            orderBy: { openedAt: 'desc' },
            take: 1,
          },
        },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: table.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'TABLE_QR_ROTATED',
        entityType: 'Table',
        entityId: table.id,
      });

      return rotated;
    });

    return toTableResponse(updated, updated.tableSessions[0] ?? null);
  }
}
