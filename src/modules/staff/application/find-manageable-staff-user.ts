import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BranchRoleStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  assertStaffCredentialsManageable,
  assertStaffVisibleToAdmin,
} from './staff-management-scope';

export const SELF_CREDENTIAL_RESET_CODE = 'SELF_CREDENTIAL_RESET';

type ManagerContext = {
  restaurantId: string;
  staffUserId: string;
  adminBranchIds: ReadonlySet<string>;
};

export async function findManageableStaffUser(
  prisma: PrismaService,
  context: ManagerContext,
  staffUserId: string,
  options: { allowSelf: boolean },
) {
  const target = await prisma.staffUser.findFirst({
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

  if (!target) {
    throw new NotFoundException({
      code: 'STAFF_USER_NOT_FOUND',
      message: 'El usuario staff no existe en el restaurante autenticado.',
    });
  }

  assertStaffVisibleToAdmin(context.adminBranchIds, target.branchRoles);

  if (target.id === context.staffUserId) {
    if (!options.allowSelf) {
      throw new BadRequestException({
        message:
          'Para cambiar tu propia contraseña usa la opción Cambiar contraseña.',
        code: SELF_CREDENTIAL_RESET_CODE,
      });
    }

    return target;
  }

  assertStaffCredentialsManageable(context.adminBranchIds, target.branchRoles);

  return target;
}
