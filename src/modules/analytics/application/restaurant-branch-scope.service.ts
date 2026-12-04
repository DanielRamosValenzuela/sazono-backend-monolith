import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import {
  CONSOLIDATED_MAX_BRANCHES,
  type ResolvedBranchScope,
} from './restaurant-analytics';

const adminRequired = () =>
  new ForbiddenException({
    code: 'CONSOLIDATED_ADMIN_REQUIRED',
    message:
      'Necesitas ser administrador de al menos una sucursal activa para ver la vista consolidada.',
  });

const tooManyBranches = () =>
  new BadRequestException({
    code: 'CONSOLIDATED_TOO_MANY_BRANCHES',
    max: CONSOLIDATED_MAX_BRANCHES,
    message: `Elegiste demasiadas sucursales. El máximo es ${CONSOLIDATED_MAX_BRANCHES}.`,
  });

@Injectable()
export class RestaurantBranchScopeService {
  constructor(
    private readonly branchAccessService: BranchAccessService,
    private readonly repository: BranchAnalyticsPrismaRepository,
  ) {}

  async resolve(
    authUser: Parameters<BranchAccessService['getStaffContext']>[0],
    requestedIds: string[] | undefined,
  ): Promise<ResolvedBranchScope> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw adminRequired();
    }

    if (requestedIds && requestedIds.length > CONSOLIDATED_MAX_BRANCHES) {
      throw tooManyBranches();
    }

    if (requestedIds?.some((id) => !context.adminBranchIds.has(id))) {
      throw new ForbiddenException({
        code: 'CONSOLIDATED_BRANCH_FORBIDDEN',
        message:
          'No tienes permisos de administrador en una de las sucursales elegidas.',
      });
    }

    const ids = requestedIds?.length
      ? requestedIds
      : [...context.adminBranchIds];
    const rows = await this.repository.findActiveBranchClocks(
      context.restaurantId,
      ids,
    );

    if (requestedIds?.length && rows.length !== requestedIds.length) {
      throw new ForbiddenException({
        code: 'BRANCH_INACTIVE',
        message: 'Esta sucursal está desactivada.',
      });
    }

    if (rows.length === 0) {
      throw adminRequired();
    }

    if (rows.length > CONSOLIDATED_MAX_BRANCHES) {
      throw tooManyBranches();
    }

    return {
      restaurantId: context.restaurantId,
      coversAllBranches: !requestedIds && context.isRestaurantOwner,
      branches: rows,
    };
  }
}
