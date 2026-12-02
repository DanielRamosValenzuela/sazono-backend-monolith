import { ForbiddenException, Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { findManageableStaffUser } from './find-manageable-staff-user';

@Injectable()
export class ResetStaffPinService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(authUser: JwtPayload, staffUserId: string): Promise<void> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para administrar usuarios internos.',
      );
    }

    const target = await findManageableStaffUser(
      this.prisma,
      context,
      staffUserId,
      { allowSelf: true },
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.staffUser.update({
        where: { id: target.id },
        data: {
          pinHash: null,
          pinSetAt: null,
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          approvalPinFailedAttempts: 0,
          approvalPinLockedUntil: null,
        },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: null,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'STAFF_PIN_RESET',
        entityType: 'StaffUser',
        entityId: target.id,
      });
    });
  }
}
