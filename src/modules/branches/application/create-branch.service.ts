import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  BranchStatus,
  Prisma,
  RestaurantStatus,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import {
  BranchAccessService,
  RESTAURANT_INACTIVE_CODE,
  RESTAURANT_INACTIVE_MESSAGE,
} from '../../../common/branch-access/branch-access.service';
import {
  isOwnerOfAllBranches,
  RESTAURANT_OWNER_REQUIRED_CODE,
} from '../../../common/branch-access/restaurant-owner';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  QR_ORDERING_ENABLED_DEFAULT,
  isQrOrderingEnabled,
} from '../../floor/domain/qr-branch-availability';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  CreateBranchDto,
  CreateBranchResponseDto,
} from '../presentation/http/dto/create-branch.dto';

export const BRANCH_QUOTA_REACHED_CODE = 'BRANCH_QUOTA_REACHED';

@Injectable()
export class CreateBranchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    dto: CreateBranchDto,
  ): Promise<CreateBranchResponseDto> {
    if (
      authUser.profileType !== LoginProfileType.STAFF ||
      !authUser.restaurantId
    ) {
      throw new ForbiddenException(
        'Solo un staff autenticado puede crear sucursales.',
      );
    }

    const staffUser = await this.prisma.staffUser.findFirst({
      where: {
        id: authUser.profileId,
        restaurantId: authUser.restaurantId,
        status: StaffUserStatus.ACTIVE,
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

    if (!staffUser) {
      throw await this.branchAccessService.unavailableStaffError(authUser);
    }

    const hasAdminRole = staffUser.branchRoles.some(
      (branchRole) => branchRole.role === Role.ADMIN,
    );

    if (!hasAdminRole && staffUser.branchRoles.length > 0) {
      throw new ForbiddenException(
        'Solo un admin de sucursal puede crear nuevas sucursales.',
      );
    }

    const branch = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { branch_quota: number; status: RestaurantStatus }[]
      >(
        Prisma.sql`SELECT branch_quota, status FROM restaurants WHERE id = ${staffUser.restaurantId}::uuid FOR NO KEY UPDATE`,
      );

      if (locked.length === 0) {
        throw new NotFoundException({
          code: 'RESTAURANT_NOT_FOUND',
          message: 'El restaurante no existe.',
        });
      }

      if (locked[0].status !== RestaurantStatus.ACTIVE) {
        throw new UnauthorizedException({
          message: RESTAURANT_INACTIVE_MESSAGE,
          code: RESTAURANT_INACTIVE_CODE,
        });
      }

      const branches = await tx.branch.findMany({
        where: { restaurantId: staffUser.restaurantId },
        select: {
          status: true,
          staffUserRoles: {
            where: {
              staffUserId: staffUser.id,
              role: Role.ADMIN,
              status: BranchRoleStatus.ACTIVE,
            },
            select: { id: true },
            take: 1,
          },
        },
        relationLoadStrategy: 'join',
      });
      const branchCount = branches.length;
      const adminBranches = branches.filter(
        (branch) => branch.staffUserRoles.length > 0,
      );

      if (adminBranches.length === 0 && branchCount > 0) {
        throw new ForbiddenException(
          'Solo un admin de sucursal puede crear nuevas sucursales.',
        );
      }

      if (
        adminBranches.length > 0 &&
        !isOwnerOfAllBranches({
          adminBranches: adminBranches.length,
          activeAdminBranches: adminBranches.filter(
            (branch) => branch.status === BranchStatus.ACTIVE,
          ).length,
          activeBranches: branches.filter(
            (branch) => branch.status === BranchStatus.ACTIVE,
          ).length,
        })
      ) {
        throw new ForbiddenException({
          message:
            'Solo un ADMIN de todas las sucursales del restaurante puede crear nuevas sucursales.',
          code: RESTAURANT_OWNER_REQUIRED_CODE,
        });
      }

      if (branchCount >= locked[0].branch_quota) {
        throw new ForbiddenException({
          message:
            'Alcanzaste el limite de sucursales de tu plan. Contacta a Sazono para aumentarlo.',
          code: BRANCH_QUOTA_REACHED_CODE,
        });
      }

      const createdBranch = await tx.branch.create({
        data: {
          restaurantId: staffUser.restaurantId,
          name: dto.name,
          address: dto.address,
          settings: {
            create: {
              qrOrderingEnabled:
                dto.settings?.qrOrderingEnabled ?? QR_ORDERING_ENABLED_DEFAULT,
              qrPaymentMode: dto.settings?.qrPaymentMode ?? 'prepaid_order',
              splitBillEnabled: dto.settings?.splitBillEnabled ?? true,
              partialDeliveryEnabled:
                dto.settings?.partialDeliveryEnabled ?? true,
              autoDeliverAfterMinutes:
                dto.settings?.autoDeliverAfterMinutes ?? null,
              tableAssignmentEnabled:
                dto.settings?.tableAssignmentEnabled ?? false,
              cashierRefundLimit: dto.settings?.cashierRefundLimit ?? null,
              refundTipDefault: dto.settings?.refundTipDefault ?? false,
              requireOpenCashSession:
                dto.settings?.requireOpenCashSession ?? true,
            },
          },
        },
        include: {
          settings: true,
        },
      });

      await tx.staffUserBranchRole.create({
        data: {
          staffUserId: staffUser.id,
          branchId: createdBranch.id,
          role: Role.ADMIN,
          status: BranchRoleStatus.ACTIVE,
        },
      });

      await this.auditService.record(tx, {
        restaurantId: staffUser.restaurantId,
        branchId: null,
        actorStaffUserId: staffUser.id,
        actorRole: Role.ADMIN,
        action: 'BRANCH_CREATED',
        entityType: 'Branch',
        entityId: createdBranch.id,
        after: {
          name: createdBranch.name,
          address: createdBranch.address,
          qrOrderingEnabled: isQrOrderingEnabled(createdBranch.settings),
          qrPaymentMode:
            createdBranch.settings?.qrPaymentMode ?? 'prepaid_order',
          requireOpenCashSession:
            createdBranch.settings?.requireOpenCashSession ?? true,
        },
      });

      return createdBranch;
    });

    await this.branchAccessService.invalidateRestaurant(staffUser.restaurantId);

    return {
      branchId: branch.id,
      restaurantId: branch.restaurantId,
      name: branch.name,
      address: branch.address,
      assignedRole: Role.ADMIN,
      settings: {
        qrOrderingEnabled: isQrOrderingEnabled(branch.settings),
        qrPaymentMode: branch.settings?.qrPaymentMode ?? 'prepaid_order',
        splitBillEnabled: branch.settings?.splitBillEnabled ?? true,
        partialDeliveryEnabled: branch.settings?.partialDeliveryEnabled ?? true,
        autoDeliverAfterMinutes:
          branch.settings?.autoDeliverAfterMinutes ?? null,
        tableAssignmentEnabled:
          branch.settings?.tableAssignmentEnabled ?? false,
        cashierRefundLimit:
          branch.settings?.cashierRefundLimit?.toString() ?? null,
        refundTipDefault: branch.settings?.refundTipDefault ?? false,
        discountApprovalPercent: branch.settings
          ? (branch.settings.discountApprovalPercent?.toString() ?? null)
          : '10',
        discountApprovalAmount:
          branch.settings?.discountApprovalAmount?.toString() ?? null,
      },
    };
  }
}
