import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BranchRoleStatus, Prisma, StaffUserStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import {
  FLOOR_ASSIGN_ROLES,
  FLOOR_REASSIGN_ANYONE_ROLES,
  TABLE_ASSIGNED_TO_OTHER_STAFF_CODE,
  TABLE_ASSIGNED_TO_OTHER_STAFF_MESSAGE,
  TABLE_ASSIGNMENT_CHANGED_CODE,
  TABLE_ASSIGN_SELF_ONLY_CODE,
  TABLE_SESSION_REASSIGNED_AUDIT_ACTION,
} from '../domain/floor-assignment-roles';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  AssignTableSessionDto,
  TableSessionResponseDto,
} from '../presentation/http/dto/floor.dto';

@Injectable()
export class AssignTableSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableSessionId: string,
    dto: AssignTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    const existingSession = await this.prisma.tableSession.findUnique({
      where: {
        id: tableSessionId,
      },
    });

    if (!existingSession) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    if (existingSession.isCounter) {
      throw new BadRequestException(
        'Las sesiones de mesa virtual no se asignan.',
      );
    }

    if (!ACTIVE_TABLE_SESSION_STATUSES.includes(existingSession.status)) {
      throw new BadRequestException(
        'Solo se puede asignar una sesion de mesa activa.',
      );
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      existingSession.branchId,
      FLOOR_ASSIGN_ROLES,
    );

    const branchSettings = await this.prisma.branchSettings.findUnique({
      where: {
        branchId: existingSession.branchId,
      },
      select: {
        tableAssignmentEnabled: true,
      },
    });

    if (!branchSettings?.tableAssignmentEnabled) {
      throw new BadRequestException(
        'La asignacion formal de mesas no esta activada para esta sucursal.',
      );
    }

    const canAssignAnyone = context.roles.some((role) =>
      FLOOR_REASSIGN_ANYONE_ROLES.includes(role),
    );
    const targetStaffUserId = dto.staffUserId ?? context.staffUserId;

    if (!canAssignAnyone && targetStaffUserId !== context.staffUserId) {
      throw new ForbiddenException({
        message:
          'Solo puedes asignarte la mesa a ti mismo. Pide a un admin o supervisor que la reasigne a otro miembro del equipo.',
        code: TABLE_ASSIGN_SELF_ONLY_CODE,
      });
    }

    const previousStaffUserId = existingSession.assignedStaffUserId;

    if (
      !canAssignAnyone &&
      previousStaffUserId &&
      previousStaffUserId !== context.staffUserId &&
      (await this.hasActiveFloorRole(
        previousStaffUserId,
        existingSession.branchId,
      ))
    ) {
      throw new ForbiddenException({
        message: TABLE_ASSIGNED_TO_OTHER_STAFF_MESSAGE,
        code: TABLE_ASSIGNED_TO_OTHER_STAFF_CODE,
        assignedStaffUserId: previousStaffUserId,
      });
    }

    if (
      targetStaffUserId !== context.staffUserId &&
      !(await this.hasActiveFloorRole(
        targetStaffUserId,
        existingSession.branchId,
      ))
    ) {
      throw new BadRequestException(
        'El staff indicado no tiene un rol operativo activo en esta sucursal.',
      );
    }

    const updatedSession = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.tableSession
        .update({
          where: {
            id: tableSessionId,
            assignedStaffUserId: previousStaffUserId,
          },
          data: {
            assignedStaffUserId: targetStaffUserId,
          },
        })
        .catch((error: unknown) => {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2025'
          ) {
            throw new ConflictException({
              message:
                'Otra persona cambió la asignación de esta mesa. Actualiza el salón e inténtalo de nuevo.',
              code: TABLE_ASSIGNMENT_CHANGED_CODE,
            });
          }

          throw error;
        });

      if (previousStaffUserId && previousStaffUserId !== targetStaffUserId) {
        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: existingSession.branchId,
          actorStaffUserId: context.staffUserId,
          actorRole:
            FLOOR_ASSIGN_ROLES.find((role) => context.roles.includes(role)) ??
            null,
          action: TABLE_SESSION_REASSIGNED_AUDIT_ACTION,
          entityType: 'TableSession',
          entityId: tableSessionId,
          before: { assignedStaffUserId: previousStaffUserId },
          after: { assignedStaffUserId: targetStaffUserId },
        });
      }

      return updated;
    });

    return {
      tableSessionId: updatedSession.id,
      tableId: updatedSession.tableId,
      branchId: updatedSession.branchId,
      status: updatedSession.status,
      openedBySource: updatedSession.openedBySource,
      openedAt: updatedSession.openedAt.toISOString(),
      closeReason: updatedSession.closeReason,
      closedAt: updatedSession.closedAt?.toISOString() ?? null,
      assignedStaffUserId: updatedSession.assignedStaffUserId,
      guestCount: updatedSession.guestCount,
    };
  }

  private async hasActiveFloorRole(
    staffUserId: string,
    branchId: string,
  ): Promise<boolean> {
    const role = await this.prisma.staffUserBranchRole.findFirst({
      where: {
        staffUserId,
        branchId,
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
    });

    return role !== null;
  }
}
