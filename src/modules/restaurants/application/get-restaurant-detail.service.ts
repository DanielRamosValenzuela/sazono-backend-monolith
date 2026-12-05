import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { BranchRoleStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { RestaurantDetailResponseDto } from '../presentation/http/dto/restaurant-detail.dto';

@Injectable()
export class GetRestaurantDetailService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
  ) {}

  async execute(restaurantId: string): Promise<RestaurantDetailResponseDto> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: {
        id: restaurantId,
      },
      include: {
        branches: {
          select: {
            id: true,
            name: true,
            address: true,
            status: true,
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
        staffUsers: {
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
        },
      },
    });

    if (!restaurant) {
      throw new NotFoundException({
        code: 'RESTAURANT_NOT_FOUND',
        message: 'El restaurante no existe.',
      });
    }

    const identities = await this.authProvider.getUsersByIds(
      restaurant.staffUsers.map((staffUser) => staffUser.authUserId),
    );
    const emailByAuthUserId = new Map(
      identities.map((identity) => [identity.authUserId, identity.email]),
    );

    return {
      restaurantId: restaurant.id,
      name: restaurant.name,
      legalName: restaurant.legalName,
      taxId: restaurant.taxId,
      businessActivity: restaurant.businessActivity,
      legalAddress: restaurant.legalAddress,
      legalCommune: restaurant.legalCommune,
      legalCity: restaurant.legalCity,
      economicActivityCode: restaurant.economicActivityCode,
      slug: restaurant.slug,
      branchQuota: restaurant.branchQuota,
      branchCount: restaurant.branches.length,
      platformFeeBps: restaurant.platformFeeBps,
      status: restaurant.status,
      currency: restaurant.currency,
      timezone: restaurant.timezone,
      defaultLanguage: restaurant.defaultLanguage,
      createdAt: restaurant.createdAt.toISOString(),
      branches: restaurant.branches.map((branch) => ({
        branchId: branch.id,
        name: branch.name,
        address: branch.address,
        status: branch.status,
      })),
      staff: restaurant.staffUsers.map((staffUser) => ({
        staffUserId: staffUser.id,
        email: emailByAuthUserId.get(staffUser.authUserId) ?? null,
        firstName: staffUser.firstName,
        lastName: staffUser.lastName,
        status: staffUser.status,
        branchRoles: staffUser.branchRoles.map((branchRole) => ({
          branchId: branchRole.branchId,
          branchName: branchRole.branch.name,
          role: branchRole.role,
        })),
      })),
    };
  }
}
