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
import { SessionRevokeReason } from '../../auth/application/refresh-session.constants';
import { RefreshSessionService } from '../../auth/application/refresh-session.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  StaffUserResponseDto,
  UpdateStaffUserDto,
} from '../presentation/http/dto/staff.dto';
import {
  assertNoAdminRoleOutOfScope,
  assertStaffEntirelyInScope,
  assertStaffVisibleToAdmin,
  keepRolesInScope,
} from './staff-management-scope';

type BranchRoleAssignment = {
  branchId: string;
  role: Role;
};

type UpdateContext = {
  staffUserId: string;
  restaurantId: string;
  adminBranchIds: Set<string>;
};

@Injectable()
export class UpdateStaffUserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly auditService: AuditService,
    private readonly refreshSessions: RefreshSessionService,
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

    const uniqueAssignments = dto.branchRoles
      ? this.getUniqueAssignments(dto.branchRoles)
      : undefined;

    const revocable =
      dto.status === StaffUserStatus.DISABLED
        ? await this.refreshSessions.isAvailable()
        : false;
    const revokedFamilies: string[] = [];

    const updatedStaffUser = await this.prisma.$transaction((tx) =>
      this.applyUpdate(
        tx,
        context,
        staffUserId,
        dto,
        uniqueAssignments,
        revocable,
        revokedFamilies,
      ),
    );

    this.refreshSessions.deny(revokedFamilies);
    await this.branchAccessService.invalidateStaff(updatedStaffUser.id);

    const [identity] = await this.authProvider
      .getUsersByIds([updatedStaffUser.authUserId])
      .catch(() => []);

    return {
      staffUserId: updatedStaffUser.id,
      authUserId: updatedStaffUser.authUserId,
      restaurantId: updatedStaffUser.restaurantId,
      email: identity?.email ?? null,
      firstName: updatedStaffUser.firstName,
      lastName: updatedStaffUser.lastName,
      status: updatedStaffUser.status,
      branchRoles: keepRolesInScope(
        context.adminBranchIds,
        updatedStaffUser.branchRoles,
      ).map((branchRole) => ({
        branchId: branchRole.branchId,
        branchName: branchRole.branch.name,
        role: branchRole.role,
      })),
    };
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    context: UpdateContext,
    staffUserId: string,
    dto: UpdateStaffUserDto,
    uniqueAssignments: BranchRoleAssignment[] | undefined,
    revocable: boolean,
    revokedFamilies: string[],
  ) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`staff-admin:${context.restaurantId}`}))`,
    );

    await tx.$queryRaw(
      Prisma.sql`SELECT s.id FROM staff_users s WHERE s.restaurant_id = ${context.restaurantId}::uuid AND (s.id = ${staffUserId}::uuid OR EXISTS (SELECT 1 FROM staff_user_branch_roles r WHERE r.staff_user_id = s.id AND r.role = 'ADMIN' AND r.status = 'ACTIVE')) ORDER BY s.id FOR UPDATE OF s`,
    );

    const targetStaffUser = await tx.staffUser.findFirst({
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
      throw new NotFoundException({
        code: 'STAFF_USER_NOT_FOUND',
        message: 'El usuario staff no existe en el restaurante autenticado.',
      });
    }

    assertStaffVisibleToAdmin(
      context.adminBranchIds,
      targetStaffUser.branchRoles,
    );

    const isSelf = targetStaffUser.id === context.staffUserId;

    if (!isSelf) {
      assertNoAdminRoleOutOfScope(
        context.adminBranchIds,
        targetStaffUser.branchRoles,
      );
    }

    if (dto.status !== undefined && dto.status !== targetStaffUser.status) {
      assertStaffEntirelyInScope(
        context.adminBranchIds,
        targetStaffUser.branchRoles,
      );
    }

    if (isSelf && dto.status === StaffUserStatus.DISABLED) {
      throw new BadRequestException(
        'No puedes desactivar tu propia cuenta staff.',
      );
    }

    const keptOutOfScopeRoles = targetStaffUser.branchRoles.filter(
      (branchRole) => !context.adminBranchIds.has(branchRole.branchId),
    );
    const nextRoles = uniqueAssignments
      ? [...keptOutOfScopeRoles, ...uniqueAssignments]
      : undefined;

    if (uniqueAssignments && nextRoles) {
      await this.assertAssignableBranches(tx, context, uniqueAssignments);

      if (
        isSelf &&
        !nextRoles.some((assignment) => assignment.role === Role.ADMIN)
      ) {
        throw new BadRequestException(
          'No puedes quitarte tu ultimo rol ADMIN.',
        );
      }
    }

    await this.assertRestaurantKeepsActiveAdmin(
      tx,
      context.restaurantId,
      targetStaffUser,
      dto,
      nextRoles,
    );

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

    if (dto.status === StaffUserStatus.DISABLED) {
      await tx.staffDeviceToken.deleteMany({
        where: { staffUserId: targetStaffUser.id },
      });

      if (revocable) {
        revokedFamilies.push(
          ...(await this.refreshSessions.revokeForProfile(
            tx,
            'staff',
            targetStaffUser.id,
            SessionRevokeReason.ACCOUNT_DISABLED,
          )),
        );
      }
    }

    if (uniqueAssignments) {
      await this.replaceAdministeredRoles(
        tx,
        context,
        targetStaffUser,
        uniqueAssignments,
      );
    }

    await this.recordChanges(tx, context, targetStaffUser, dto, nextRoles);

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
  }

  private async replaceAdministeredRoles(
    tx: Prisma.TransactionClient,
    context: UpdateContext,
    targetStaffUser: { id: string; branchRoles: BranchRoleAssignment[] },
    assignments: BranchRoleAssignment[],
  ): Promise<void> {
    await tx.staffUserBranchRole.updateMany({
      where: {
        staffUserId: targetStaffUser.id,
        branchId: {
          in: [...context.adminBranchIds],
        },
        status: BranchRoleStatus.ACTIVE,
        NOT: assignments.map(({ branchId, role }) => ({ branchId, role })),
      },
      data: {
        status: BranchRoleStatus.INACTIVE,
      },
    });

    const alreadyActive = new Set(
      targetStaffUser.branchRoles.map(
        (branchRole) => `${branchRole.branchId}:${branchRole.role}`,
      ),
    );

    const toActivate = assignments
      .filter(
        (assignment) =>
          !alreadyActive.has(`${assignment.branchId}:${assignment.role}`),
      )
      .map(({ branchId, role }) => ({ branchId, role }));

    if (toActivate.length === 0) {
      return;
    }

    await tx.staffUserBranchRole.updateMany({
      where: {
        staffUserId: targetStaffUser.id,
        OR: toActivate,
      },
      data: {
        status: BranchRoleStatus.ACTIVE,
      },
    });

    await tx.staffUserBranchRole.createMany({
      data: toActivate.map(({ branchId, role }) => ({
        staffUserId: targetStaffUser.id,
        branchId,
        role,
        status: BranchRoleStatus.ACTIVE,
      })),
      skipDuplicates: true,
    });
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
    nextRoles: BranchRoleAssignment[] | undefined,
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
      nextRoles &&
      roleKeys(nextRoles).join() !== roleKeys(target.branchRoles).join()
    ) {
      await this.auditService.record(tx, {
        ...base,
        action: 'STAFF_ROLES_CHANGED',
        before: { branchRoles: target.branchRoles },
        after: { branchRoles: nextRoles },
      });
    }
  }

  private async assertAssignableBranches(
    tx: Prisma.TransactionClient,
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

    const branches = await tx.branch.findMany({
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
      throw new BadRequestException({
        code: 'BRANCH_SCOPE_INVALID',
        message:
          'Una o mas sucursales no existen o no pertenecen al restaurante autenticado.',
      });
    }
  }

  private async assertRestaurantKeepsActiveAdmin(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    targetStaffUser: {
      id: string;
      status: StaffUserStatus;
      branchRoles: BranchRoleAssignment[];
    },
    dto: UpdateStaffUserDto,
    replacementRoles: BranchRoleAssignment[] | undefined,
  ): Promise<void> {
    const otherActiveAdmins = await tx.staffUser.count({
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
    const finalRoles = replacementRoles ?? targetStaffUser.branchRoles;
    const remainsActiveAdmin =
      nextStatus === StaffUserStatus.ACTIVE &&
      finalRoles.some((branchRole) => branchRole.role === Role.ADMIN);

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
