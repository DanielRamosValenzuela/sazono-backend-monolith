import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { BranchRoleStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { StaffUserResponseDto } from '../presentation/http/dto/staff.dto';
import {
  isStaffVisibleToAdmin,
  keepRolesInScope,
} from './staff-management-scope';

@Injectable()
export class ListStaffUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
  ) {}

  async execute(authUser: JwtPayload): Promise<StaffUserResponseDto[]> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para administrar usuarios internos.',
      );
    }

    const staffUsers = await this.prisma.staffUser.findMany({
      where: {
        restaurantId: context.restaurantId,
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
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });

    const visibleStaffUsers = staffUsers.filter((staffUser) =>
      isStaffVisibleToAdmin(context.adminBranchIds, staffUser.branchRoles),
    );

    const identities = await Promise.all(
      visibleStaffUsers.map((staffUser) =>
        this.authProvider.getUserById(staffUser.authUserId),
      ),
    );
    const emailByAuthUserId = new Map<string, string | null>();

    identities.forEach((identity) => {
      if (identity) {
        emailByAuthUserId.set(identity.authUserId, identity.email);
      }
    });

    return visibleStaffUsers.map((staffUser) => ({
      staffUserId: staffUser.id,
      authUserId: staffUser.authUserId,
      restaurantId: staffUser.restaurantId,
      email: emailByAuthUserId.get(staffUser.authUserId) ?? null,
      firstName: staffUser.firstName,
      lastName: staffUser.lastName,
      status: staffUser.status,
      hasPin: Boolean(staffUser.pinHash),
      branchRoles: keepRolesInScope(
        context.adminBranchIds,
        staffUser.branchRoles,
      ).map((branchRole) => ({
        branchId: branchRole.branchId,
        branchName: branchRole.branch.name,
        role: branchRole.role,
      })),
    }));
  }
}
