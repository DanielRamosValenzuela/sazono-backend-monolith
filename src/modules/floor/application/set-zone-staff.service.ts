import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BranchRoleStatus, Role, StaffUserStatus } from '@prisma/client';
import { highestRole } from '../../../common/audit/actor-role';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { FLOOR_ASSIGN_ROLES } from '../domain/floor-assignment-roles';
import { lockTableZone } from './lock-table-zone';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  SetZoneStaffDto,
  TableZoneResponseDto,
} from '../presentation/http/dto/floor.dto';

@Injectable()
export class SetZoneStaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    zoneId: string,
    dto: SetZoneStaffDto,
  ): Promise<TableZoneResponseDto> {
    const zone = await this.prisma.tableZone.findUnique({
      where: {
        id: zoneId,
      },
    });

    if (!zone) {
      throw new NotFoundException({
        message: 'La zona indicada no existe.',
        code: 'ZONE_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      zone.branchId,
      [Role.ADMIN, Role.SUPERVISOR],
    );

    const uniqueStaffUserIds = Array.from(new Set(dto.staffUserIds));

    if (uniqueStaffUserIds.length > 0) {
      const eligibleStaff = await this.prisma.staffUserBranchRole.findMany({
        where: {
          staffUserId: {
            in: uniqueStaffUserIds,
          },
          branchId: zone.branchId,
          status: BranchRoleStatus.ACTIVE,
          role: {
            in: FLOOR_ASSIGN_ROLES,
          },
          staffUser: {
            status: StaffUserStatus.ACTIVE,
          },
        },
        select: {
          staffUserId: true,
        },
        distinct: ['staffUserId'],
      });

      if (eligibleStaff.length !== uniqueStaffUserIds.length) {
        throw new BadRequestException(
          'Uno o mas miembros del equipo indicados no tienen un rol operativo activo en esta sucursal.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (!(await lockTableZone(tx, zoneId))) {
        throw new NotFoundException({
          code: 'ZONE_NOT_FOUND',
          message: 'La zona indicada no existe.',
        });
      }

      const previousStaffUserIds = (
        await tx.staffUserZone.findMany({
          where: { zoneId },
          select: { staffUserId: true },
        })
      ).map((member) => member.staffUserId);

      await tx.staffUserZone.deleteMany({
        where: {
          zoneId,
        },
      });
      await tx.staffUserZone.createMany({
        data: uniqueStaffUserIds.map((staffUserId) => ({
          staffUserId,
          zoneId,
        })),
      });

      if (
        previousStaffUserIds.length === uniqueStaffUserIds.length &&
        uniqueStaffUserIds.every((id) => previousStaffUserIds.includes(id))
      ) {
        return;
      }

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: zone.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: highestRole(context.roles),
        action: 'TABLE_ZONE_STAFF_CHANGED',
        entityType: 'TableZone',
        entityId: zoneId,
        before: { name: zone.name, staffUserIds: previousStaffUserIds },
        after: { name: zone.name, staffUserIds: uniqueStaffUserIds },
      });
    });

    const updatedZone = await this.prisma.tableZone.findUnique({
      where: {
        id: zoneId,
      },
      include: {
        tables: {
          select: {
            id: true,
          },
        },
        staffMembers: {
          select: {
            staffUserId: true,
          },
        },
      },
    });

    if (!updatedZone) {
      throw new NotFoundException({
        code: 'ZONE_NOT_FOUND',
        message: 'La zona indicada no existe.',
      });
    }

    return {
      zoneId: updatedZone.id,
      branchId: updatedZone.branchId,
      name: updatedZone.name,
      tableIds: updatedZone.tables.map((table) => table.id),
      staffUserIds: updatedZone.staffMembers.map(
        (member) => member.staffUserId,
      ),
    };
  }
}
