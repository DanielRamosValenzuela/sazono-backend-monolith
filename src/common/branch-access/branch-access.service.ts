import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  BranchStatus,
  RestaurantStatus,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { PrismaService } from '../prisma/prisma.service';
import { isOwnerOfAllBranches } from './restaurant-owner';
import { SupportSessionViewService } from './support-session-view.service';
import { SUPPORT_SESSION_STAFF_ID } from '../../modules/auth/application/impersonation';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';

export type BranchAccessContext = {
  staffUserId: string;
  restaurantId: string;
  branchId: string;
  roles: Role[];
};

export type StaffContext = {
  staffUserId: string;
  restaurantId: string;
  memberBranchIds: Set<string>;
  adminBranchIds: Set<string>;
  roles: Set<Role>;
  isRestaurantOwner: boolean;
};

type CachedStaffAccess = {
  staffUserId: string;
  restaurantId: string;
  restaurantActive?: boolean;
  restaurantActiveBranchCount?: number;
  inactiveBranchIds?: string[];
  branchRoles: Array<{ branchId: string; role: Role }>;
};

export const RESTAURANT_INACTIVE_CODE = 'RESTAURANT_INACTIVE';
export const RESTAURANT_INACTIVE_MESSAGE =
  'Este restaurante está desactivado. Contacta a Sazono.';
export const BRANCH_INACTIVE_CODE = 'BRANCH_INACTIVE';
export const ACCOUNT_DISABLED_CODE = 'ACCOUNT_DISABLED';
export const ACCOUNT_DISABLED_MESSAGE =
  'Tu cuenta está desactivada. Habla con el administrador de tu restaurante.';

export const STAFF_ACCESS_CACHE_TTL_MS = 20_000;

const staffAccessCacheKey = (staffUserId: string) =>
  `staff-access:${staffUserId}`;

@Injectable()
export class BranchAccessService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
    private readonly supportView: SupportSessionViewService,
  ) {}

  invalidateSupportSession(sessionId: string): Promise<void> {
    return this.supportView.invalidate(sessionId);
  }

  invalidateStaff(staffUserId: string): Promise<void> {
    return this.cache.delete(staffAccessCacheKey(staffUserId));
  }

  async invalidateRestaurant(restaurantId: string): Promise<void> {
    const members = await this.prisma.staffUser.findMany({
      where: { restaurantId },
      select: { id: true },
    });

    await Promise.all(
      members.map((member) =>
        this.cache.delete(staffAccessCacheKey(member.id)),
      ),
    );
  }

  async unavailableStaffError(
    authUser: JwtPayload,
  ): Promise<UnauthorizedException | ForbiddenException> {
    const profile = await this.prisma.staffUser.findUnique({
      where: { id: authUser.profileId },
      select: { status: true, restaurantId: true },
    });

    if (
      profile &&
      profile.restaurantId === authUser.restaurantId &&
      profile.status === StaffUserStatus.DISABLED
    ) {
      return new UnauthorizedException({
        statusCode: 401,
        code: ACCOUNT_DISABLED_CODE,
        error: 'Unauthorized',
        message: ACCOUNT_DISABLED_MESSAGE,
      });
    }

    return new ForbiddenException(
      'El perfil staff autenticado no esta disponible para este restaurante.',
    );
  }

  private restaurantInactiveError(): UnauthorizedException {
    return new UnauthorizedException({
      message: RESTAURANT_INACTIVE_MESSAGE,
      code: RESTAURANT_INACTIVE_CODE,
    });
  }

  private async findActiveStaffAccess(
    staffUserId: string,
    restaurantId: string,
    skipCache: boolean,
  ): Promise<{ access: CachedStaffAccess | null; fromCache: boolean }> {
    const key = staffAccessCacheKey(staffUserId);

    if (!skipCache) {
      const cached = await this.cache.get<CachedStaffAccess>(key);

      if (cached && cached.restaurantId === restaurantId) {
        return { access: cached, fromCache: true };
      }
    }

    const staffUser = await this.prisma.staffUser.findFirst({
      where: {
        id: staffUserId,
        restaurantId,
        status: StaffUserStatus.ACTIVE,
      },
      include: {
        restaurant: {
          select: {
            status: true,
            _count: {
              select: {
                branches: { where: { status: BranchStatus.ACTIVE } },
              },
            },
          },
        },
        branchRoles: {
          where: {
            status: BranchRoleStatus.ACTIVE,
          },
          select: {
            branchId: true,
            role: true,
            branch: {
              select: {
                status: true,
              },
            },
          },
        },
      },
    });

    if (!staffUser) {
      await this.cache.delete(key);
      return { access: null, fromCache: false };
    }

    const access: CachedStaffAccess = {
      staffUserId: staffUser.id,
      restaurantId: staffUser.restaurantId,
      restaurantActive: staffUser.restaurant.status === RestaurantStatus.ACTIVE,
      restaurantActiveBranchCount: staffUser.restaurant._count.branches,
      inactiveBranchIds: staffUser.branchRoles
        .filter(
          (branchRole) => branchRole.branch.status === BranchStatus.INACTIVE,
        )
        .map((branchRole) => branchRole.branchId),
      branchRoles: staffUser.branchRoles.map(({ branchId, role }) => ({
        branchId,
        role,
      })),
    };

    await this.cache.set(key, access, STAFF_ACCESS_CACHE_TTL_MS);

    return { access, fromCache: false };
  }

  async ensureAccess(
    authUser: JwtPayload,
    branchId: string,
    allowedRoles: Role[],
    options?: { fresh?: boolean },
  ): Promise<BranchAccessContext> {
    if (authUser.imp) {
      return this.ensureSupportAccess(authUser, branchId, allowedRoles);
    }

    if (
      authUser.profileType !== LoginProfileType.STAFF ||
      !authUser.restaurantId
    ) {
      throw new ForbiddenException(
        'Solo un staff autenticado puede operar sobre esta sucursal.',
      );
    }

    const rolesOnBranch = (access: CachedStaffAccess | null) =>
      (access?.branchRoles ?? [])
        .filter((branchRole) => branchRole.branchId === branchId)
        .map((branchRole) => branchRole.role);

    const isAccepted = (access: CachedStaffAccess | null) =>
      access !== null &&
      access.restaurantActive !== false &&
      access.inactiveBranchIds?.includes(branchId) !== true &&
      rolesOnBranch(access).some((role) => allowedRoles.includes(role));

    const firstLookup = await this.findActiveStaffAccess(
      authUser.profileId,
      authUser.restaurantId,
      options?.fresh === true,
    );
    let staffUser = firstLookup.access;

    if (firstLookup.fromCache && !isAccepted(staffUser)) {
      staffUser = (
        await this.findActiveStaffAccess(
          authUser.profileId,
          authUser.restaurantId,
          true,
        )
      ).access;
    }

    if (!staffUser) {
      throw await this.unavailableStaffError(authUser);
    }

    if (staffUser.restaurantActive === false) {
      throw this.restaurantInactiveError();
    }

    const roles = rolesOnBranch(staffUser);

    if (!roles.some((role) => allowedRoles.includes(role))) {
      throw new ForbiddenException(
        'No tienes permisos suficientes sobre esta sucursal.',
      );
    }

    if (staffUser.inactiveBranchIds?.includes(branchId)) {
      throw new ForbiddenException({
        message: 'Esta sucursal está desactivada.',
        code: BRANCH_INACTIVE_CODE,
      });
    }

    return {
      staffUserId: staffUser.staffUserId,
      restaurantId: staffUser.restaurantId,
      branchId,
      roles,
    };
  }

  async getStaffContext(authUser: JwtPayload): Promise<StaffContext> {
    if (authUser.imp) {
      return this.getSupportStaffContext(authUser);
    }

    if (
      authUser.profileType !== LoginProfileType.STAFF ||
      !authUser.restaurantId
    ) {
      throw new ForbiddenException(
        'Solo un staff autenticado puede realizar esta accion.',
      );
    }

    const firstLookup = await this.findActiveStaffAccess(
      authUser.profileId,
      authUser.restaurantId,
      false,
    );
    const access =
      firstLookup.fromCache &&
      (firstLookup.access?.restaurantActive === false ||
        firstLookup.access?.restaurantActiveBranchCount === undefined)
        ? (
            await this.findActiveStaffAccess(
              authUser.profileId,
              authUser.restaurantId,
              true,
            )
          ).access
        : firstLookup.access;

    if (!access) {
      throw await this.unavailableStaffError(authUser);
    }

    if (access.restaurantActive === false) {
      throw this.restaurantInactiveError();
    }

    const memberBranchIds = new Set(
      access.branchRoles.map((branchRole) => branchRole.branchId),
    );
    const adminBranchIds = new Set(
      access.branchRoles
        .filter((branchRole) => branchRole.role === Role.ADMIN)
        .map((branchRole) => branchRole.branchId),
    );

    return {
      staffUserId: access.staffUserId,
      restaurantId: access.restaurantId,
      memberBranchIds,
      adminBranchIds,
      roles: new Set(access.branchRoles.map((branchRole) => branchRole.role)),
      isRestaurantOwner: isOwnerOfAllBranches({
        adminBranches: adminBranchIds.size,
        activeAdminBranches: [...adminBranchIds].filter(
          (branchId) => !access.inactiveBranchIds?.includes(branchId),
        ).length,
        activeBranches:
          access.restaurantActiveBranchCount ?? Number.POSITIVE_INFINITY,
      }),
    };
  }

  private async ensureSupportAccess(
    authUser: JwtPayload,
    branchId: string,
    allowedRoles: Role[],
  ): Promise<BranchAccessContext> {
    const view = await this.supportView.resolve(authUser);

    if (
      !allowedRoles.includes(Role.ADMIN) ||
      !view.branches.some((branch) => branch.id === branchId)
    ) {
      throw new ForbiddenException(
        'No tienes permisos suficientes sobre esta sucursal.',
      );
    }

    return {
      staffUserId: SUPPORT_SESSION_STAFF_ID,
      restaurantId: view.restaurantId,
      branchId,
      roles: [Role.ADMIN],
    };
  }

  private async getSupportStaffContext(
    authUser: JwtPayload,
  ): Promise<StaffContext> {
    const view = await this.supportView.resolve(authUser);
    const branchIds = view.branches.map((branch) => branch.id);

    return {
      staffUserId: SUPPORT_SESSION_STAFF_ID,
      restaurantId: view.restaurantId,
      memberBranchIds: new Set(branchIds),
      adminBranchIds: new Set(branchIds),
      roles: new Set([Role.ADMIN]),
      isRestaurantOwner: true,
    };
  }
}
