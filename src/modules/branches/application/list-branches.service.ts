import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { mapBranchToResponse } from './branch-mapper';
import { BranchTipConfigService } from './branch-tip-config.service';
import type { BranchResponseDto } from '../presentation/http/dto/branch.dto';

@Injectable()
export class ListBranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly branchTipConfigService: BranchTipConfigService,
  ) {}

  async execute(authUser: JwtPayload): Promise<BranchResponseDto[]> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    const seesAllBranches = context.isRestaurantOwner;

    if (!seesAllBranches && context.memberBranchIds.size === 0) {
      return [];
    }

    const branches = await this.prisma.branch.findMany({
      where: {
        restaurantId: context.restaurantId,
        ...(seesAllBranches
          ? {}
          : {
              id: {
                in: [...context.memberBranchIds],
              },
            }),
      },
      include: {
        settings: true,
        restaurant: { select: { timezone: true } },
      },
      orderBy: {
        name: 'asc',
      },
    });

    const tipConfigs = await this.branchTipConfigService.readMany(
      branches.map((branch) => branch.id),
    );

    return branches.map((branch) =>
      mapBranchToResponse(branch, tipConfigs?.get(branch.id) ?? null),
    );
  }
}
