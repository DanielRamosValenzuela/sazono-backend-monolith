import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';

const TABLE_HAS_HISTORY = {
  message:
    'La mesa ya tiene historial de cuentas y no se puede eliminar. Deshabilítala para retirarla del servicio.',
  code: 'TABLE_HAS_HISTORY',
};

@Injectable()
export class DeleteTableService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(authUser: JwtPayload, tableId: string): Promise<void> {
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
        message: 'La mesa virtual no se puede eliminar.',
        code: 'TABLE_VIRTUAL',
      });
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM tables WHERE id = ${table.id}::uuid FOR UPDATE`,
        );

        const sessions = await tx.tableSession.count({
          where: { tableId: table.id },
        });

        if (sessions > 0) {
          throw new ConflictException(TABLE_HAS_HISTORY);
        }

        await tx.table.delete({ where: { id: table.id } });

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: table.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'TABLE_DELETED',
          entityType: 'Table',
          entityId: table.id,
          before: { code: table.code, name: table.name },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2003') {
          throw new ConflictException(TABLE_HAS_HISTORY);
        }
        if (error.code === 'P2025') {
          throw new NotFoundException({
            message: 'La mesa indicada no existe.',
            code: 'TABLE_NOT_FOUND',
          });
        }
      }
      throw error;
    }
  }
}
