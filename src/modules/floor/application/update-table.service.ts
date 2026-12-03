import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role, TableStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { COUNTER_TABLE_CODE } from '../domain/counter-table';
import type { TableResponseDto } from '../presentation/http/dto/floor.dto';
import type { UpdateTableDto } from '../presentation/http/dto/table-management.dto';
import { toTableResponse } from './table-response';

const DUPLICATE_TABLE_CODE_MESSAGE =
  'Ya existe una mesa con ese código en la sucursal.';

@Injectable()
export class UpdateTableService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableId: string,
    dto: UpdateTableDto,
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
      [Role.ADMIN, Role.SUPERVISOR],
    );

    if (table.isVirtual) {
      throw new BadRequestException({
        message: 'La mesa virtual no se puede modificar.',
        code: 'TABLE_VIRTUAL',
      });
    }

    const codeChanges = dto.code !== undefined && dto.code !== table.code;
    const disabling =
      dto.status === TableStatus.DISABLED &&
      table.status !== TableStatus.DISABLED;
    const enabling =
      dto.status === TableStatus.AVAILABLE &&
      table.status === TableStatus.DISABLED;

    if (codeChanges) {
      if (dto.code!.toUpperCase() === COUNTER_TABLE_CODE) {
        throw new BadRequestException({
          message: `El código ${COUNTER_TABLE_CODE} está reservado para la mesa virtual.`,
          code: 'TABLE_CODE_RESERVED',
        });
      }

      const duplicate = await this.prisma.table.findFirst({
        where: {
          branchId: table.branchId,
          id: { not: table.id },
          code: { equals: dto.code, mode: 'insensitive' },
        },
        select: { id: true },
      });

      if (duplicate) {
        throw new ConflictException({
          message: DUPLICATE_TABLE_CODE_MESSAGE,
          code: 'TABLE_CODE_TAKEN',
        });
      }
    }

    const data: Prisma.TableUpdateInput = {};

    if (codeChanges) {
      data.code = dto.code;
    }
    if (dto.name !== undefined && dto.name !== table.name) {
      data.name = dto.name;
    }
    if (dto.capacity !== undefined && dto.capacity !== table.capacity) {
      data.capacity = dto.capacity;
    }
    if (disabling) {
      data.status = TableStatus.DISABLED;
    }
    if (enabling) {
      data.status = TableStatus.AVAILABLE;
    }

    const requiresIdleTable = codeChanges || disabling;

    if (Object.keys(data).length === 0) {
      return this.loadResponse(table.id);
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM tables WHERE id = ${table.id}::uuid FOR UPDATE`,
        );

        if (requiresIdleTable) {
          const activeSession = await tx.tableSession.findFirst({
            where: {
              tableId: table.id,
              status: { in: ACTIVE_TABLE_SESSION_STATUSES },
            },
            select: { id: true },
          });

          if (activeSession) {
            throw new ConflictException({
              message: disabling
                ? 'La mesa tiene una cuenta abierta. Ciérrala antes de deshabilitarla.'
                : 'La mesa tiene una cuenta abierta. Ciérrala antes de cambiar su código.',
              code: 'TABLE_HAS_ACTIVE_SESSION',
            });
          }
        }

        await tx.table.update({ where: { id: table.id }, data });

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: table.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: context.roles.includes(Role.ADMIN)
            ? Role.ADMIN
            : Role.SUPERVISOR,
          action: 'TABLE_UPDATED',
          entityType: 'Table',
          entityId: table.id,
          before: {
            code: table.code,
            name: table.name,
            capacity: table.capacity,
            status: table.status,
          },
          after: data as Prisma.InputJsonValue,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          message: DUPLICATE_TABLE_CODE_MESSAGE,
          code: 'TABLE_CODE_TAKEN',
        });
      }
      throw error;
    }

    return this.loadResponse(table.id);
  }

  private async loadResponse(tableId: string): Promise<TableResponseDto> {
    const table = await this.prisma.table.findUniqueOrThrow({
      where: { id: tableId },
      include: {
        tableSessions: {
          where: { status: { in: ACTIVE_TABLE_SESSION_STATUSES } },
          orderBy: { openedAt: 'desc' },
          take: 1,
        },
      },
    });

    return toTableResponse(table, table.tableSessions[0] ?? null);
  }
}
