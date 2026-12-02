import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  Prisma,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  StaffUserResponseDto,
  UpdateStaffUserDto,
} from '../presentation/http/dto/staff.dto';

type BranchRoleAssignment = {
  branchId: string;
  role: Role;
};

@Injectable()
export class UpdateStaffUserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    staffUserId: string,
    dto: UpdateStaffUserDto,
  ): Promise<StaffUserResponseDto> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para administrar usuarios internos.',
      );
    }

    const hasChanges =
      dto.firstName !== undefined ||
      dto.lastName !== undefined ||
      dto.status !== undefined ||
      dto.branchRoles !== undefined;

    if (!hasChanges) {
      throw new BadRequestException(
        'Debes enviar al menos un campo para actualizar.',
      );
    }

    const targetStaffUser = await this.prisma.staffUser.findFirst({
      where: {
        id: staffUserId,
        restaurantId: context.restaurantId,
      },
      include: {
        branchRoles: {
          where: {
            status: BranchRoleStatus.ACTIVE,
          },
          select: {
            branchId: true,
            role: true,
          },
        },
      },
    });

    if (!targetStaffUser) {
      throw new NotFoundException(
        'El usuario staff no existe en el restaurante autenticado.',
      );
    }

    const isSelf = targetStaffUser.id === context.staffUserId;

    if (isSelf && dto.status === StaffUserStatus.DISABLED) {
      throw new BadRequestException(
        'No puedes desactivar tu propia cuenta staff.',
      );
    }

    const uniqueAssignments = dto.branchRoles
      ? this.getUniqueAssignments(dto.branchRoles)
      : undefined;

    if (uniqueAssignments) {
      await this.assertAssignableBranches(context, uniqueAssignments);

      if (
        isSelf &&
        !uniqueAssignments.some((assignment) => assignment.role === Role.ADMIN)
      ) {
        throw new BadRequestException(
          'No puedes quitarte tu ultimo rol ADMIN.',
        );
      }
    }

    await this.assertRestaurantKeepsActiveAdmin(
      context.restaurantId,
      targetStaffUser,
      dto,
      uniqueAssignments,
    );

    const updatedStaffUser = await this.prisma.$transaction(async (tx) => {
      const data: Prisma.StaffUserUpdateInput = {};

      if (dto.firstName !== undefined) {
        data.firstName = dto.firstName;
      }

      if (dto.lastName !== undefined) {
        data.lastName = dto.lastName;
      }

      if (dto.status !== undefined) {
        data.status = dto.status;
      }

      if (Object.keys(data).length > 0) {
        await tx.staffUser.update({
          where: {
            id: targetStaffUser.id,
          },
          data,
        });
      }

      if (uniqueAssignments) {
        await tx.staffUserBranchRole.updateMany({
          where: {
            staffUserId: targetStaffUser.id,
          },
          data: {
            status: BranchRoleStatus.INACTIVE,
          },
        });

        for (const assignment of uniqueAssignments) {
          await tx.staffUserBranchRole.upsert({
            where: {
              staffUserId_branchId_role: {
                staffUserId: targetStaffUser.id,
                branchId: assignment.branchId,
                role: assignment.role,
              },
            },
            update: {
              status: BranchRoleStatus.ACTIVE,
            },
            create: {
              staffUserId: targetStaffUser.id,
              branchId: assignment.branchId,
              role: assignment.role,
              status: BranchRoleStatus.ACTIVE,
            },
          });
        }
      }

      await this.recordChanges(
        tx,
        context,
        targetStaffUser,
        dto,
        uniqueAssignments,
      );

      return tx.staffUser.findUniqueOrThrow({
        where: {
          id: targetStaffUser.id,
        },
        include: {
          branchRoles: {
            where: {
              status: BranchRoleStatus.ACTIVE,
            },
            include: {
              branch: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      });
    });

    await this.branchAccessService.invalidateStaff(targetStaffUser.id);

    const identity = await this.authProvider.getUserById(
      updatedStaffUser.authUserId,
    );

    return {
      staffUserId: updatedStaffUser.id,
      authUserId: updatedStaffUser.authUserId,
      restaurantId: updatedStaffUser.restaurantId,
      email: identity?.email ?? null,
      firstName: updatedStaffUser.firstName,
      lastName: updatedStaffUser.lastName,
      status: updatedStaffUser.status,
      branchRoles: updatedStaffUser.branchRoles.map((branchRole) => ({
        branchId: branchRole.branchId,
        branchName: branchRole.branch.name,
        role: branchRole.role,
      })),
    };
  }

  private async recordChanges(
    tx: Prisma.TransactionClient,
    context: { restaurantId: string; staffUserId: string },
    target: {
      id: string;
      firstName: string;
      lastName: string;
      status: StaffUserStatus;
      branchRoles: BranchRoleAssignment[];
    },
    dto: UpdateStaffUserDto,
    assignments: BranchRoleAssignment[] | undefined,
  ): Promise<void> {
    const base = {
      restaurantId: context.restaurantId,
      branchId: null,
      actorStaffUserId: context.staffUserId,
      actorRole: Role.ADMIN,
      entityType: 'StaffUser',
      entityId: target.id,
    };
    const roleKeys = (items: BranchRoleAssignment[]) =>
      items.map((item) => `${item.branchId}:${item.role}`).sort();
    const nameChanged =
      (dto.firstName !== undefined && dto.firstName !== target.firstName) ||
      (dto.lastName !== undefined && dto.lastName !== target.lastName);

    if (nameChanged) {
      await this.auditService.record(tx, {
        ...base,
        action: 'STAFF_UPDATED',
        before: { firstName: target.firstName, lastName: target.lastName },
        after: {
          firstName: dto.firstName ?? target.firstName,
          lastName: dto.lastName ?? target.lastName,
        },
      });
    }

    if (dto.status !== undefined && dto.status !== target.status) {
      await this.auditService.record(tx, {
        ...base,
        action: 'STAFF_STATUS_CHANGED',
        before: { status: target.status },
        after: { status: dto.status },
      });
    }

    if (
      assignments &&
      roleKeys(assignments).join() !== roleKeys(target.branchRoles).join()
    ) {
      await this.auditService.record(tx, {
        ...base,
        action: 'STAFF_ROLES_CHANGED',
        before: { branchRoles: target.branchRoles },
        after: { branchRoles: assignments },
      });
    }
  }

  private async assertAssignableBranches(
    context: { restaurantId: string; adminBranchIds: Set<string> },
    assignments: BranchRoleAssignment[],
  ): Promise<void> {
    const branchIds = [
      ...new Set(assignments.map((assignment) => assignment.branchId)),
    ];

    for (const branchId of branchIds) {
      if (!context.adminBranchIds.has(branchId)) {
        throw new ForbiddenException(
          'Solo puedes asignar roles sobre sucursales donde seas ADMIN.',
        );
      }
    }

    const branches = await this.prisma.branch.findMany({
      where: {
        id: {
          in: branchIds,
        },
        restaurantId: context.restaurantId,
      },
      select: {
        id: true,
      },
    });

    if (branches.length !== branchIds.length) {
      throw new BadRequestException(
        'Una o mas sucursales no existen o no pertenecen al restaurante autenticado.',
      );
    }
  }

  private async assertRestaurantKeepsActiveAdmin(
    restaurantId: string,
    targetStaffUser: {
      id: string;
      status: StaffUserStatus;
      branchRoles: BranchRoleAssignment[];
    },
    dto: UpdateStaffUserDto,
    uniqueAssignments: BranchRoleAssignment[] | undefined,
  ): Promise<void> {
    const otherActiveAdmins = await this.prisma.staffUser.count({
      where: {
        restaurantId,
        id: {
          not: targetStaffUser.id,
        },
        status: StaffUserStatus.ACTIVE,
        branchRoles: {
          some: {
            role: Role.ADMIN,
            status: BranchRoleStatus.ACTIVE,
          },
        },
      },
    });

    if (otherActiveAdmins > 0) {
      return;
    }

    const nextStatus = dto.status ?? targetStaffUser.status;
    const nextRoles = uniqueAssignments ?? targetStaffUser.branchRoles;
    const remainsActiveAdmin =
      nextStatus === StaffUserStatus.ACTIVE &&
      nextRoles.some((branchRole) => branchRole.role === Role.ADMIN);

    if (!remainsActiveAdmin) {
      throw new ConflictException(
        'La operacion dejaria al restaurante sin ningun staff ACTIVE con rol ADMIN activo.',
      );
    }
  }

  private getUniqueAssignments(
    branchRoles: BranchRoleAssignment[],
  ): BranchRoleAssignment[] {
    const seen = new Set<string>();

    return branchRoles.filter((branchRole) => {
      const key = `${branchRole.branchId}:${branchRole.role}`;

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  }
}
