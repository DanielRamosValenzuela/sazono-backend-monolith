import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { BranchRoleStatus, BranchStatus, Role } from '@prisma/client';
import { isOwnerOfAllBranches } from '../../../common/branch-access/restaurant-owner';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginAttemptsService } from '../../auth/application/login-attempts.service';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type {
  RestaurantDetailResponseDto,
  RestaurantDetailStaffResetEmailDto,
} from '../presentation/http/dto/restaurant-detail.dto';
import {
  currentFeePeriod,
  feeBpsForPeriod,
  nextFeePeriod,
  type FeeRate,
} from '../../platform-billing/domain/fee-rate';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const READ_ROUTE = 'GET /restaurants/:restaurantId';

const futureIso = (date: Date | null, now: number) =>
  date && date.getTime() > now ? date.toISOString() : null;

function scheduledFeeBps(restaurant: {
  timezone: string;
  platformFeeBps: number;
  feeRates?: FeeRate[];
}): number | null {
  const current = feeBpsForPeriod(
    currentFeePeriod(restaurant.timezone),
    restaurant.platformFeeBps,
    restaurant.feeRates,
  );
  const next = feeBpsForPeriod(
    nextFeePeriod(restaurant.timezone),
    restaurant.platformFeeBps,
    restaurant.feeRates,
  );

  return next === current ? null : next;
}

@Injectable()
export class GetRestaurantDetailService {
  private readonly logger = new Logger(GetRestaurantDetailService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly loginAttempts: LoginAttemptsService,
  ) {}

  async execute(
    restaurantId: string,
    platformAdminId: string,
  ): Promise<RestaurantDetailResponseDto> {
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
        feeRates: {
          select: {
            effectiveMonth: true,
            feeBps: true,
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

    const now = Date.now();
    const staffIds = restaurant.staffUsers.map((staffUser) => staffUser.id);
    const authUserIds = restaurant.staffUsers.map(
      (staffUser) => staffUser.authUserId,
    );
    const [identities, sessions, resetCounts, devices] = await Promise.all([
      this.authProvider.getUsersByIds(authUserIds),
      this.prisma.authRefreshToken.groupBy({
        by: ['profileId'],
        where: {
          profileType: LoginProfileType.STAFF,
          profileId: { in: staffIds },
        },
        _max: { issuedAt: true },
      }),
      this.prisma.passwordResetToken.groupBy({
        by: ['authUserId'],
        where: {
          authUserId: { in: authUserIds },
          createdAt: { gte: new Date(now - HOUR_MS) },
        },
        _count: { _all: true },
      }),
      this.prisma.staffDeviceToken.findMany({
        where: { staffUserId: { in: staffIds } },
        orderBy: { lastSeenAt: 'desc' },
        select: {
          staffUserId: true,
          platform: true,
          soundEnabled: true,
          lastSeenAt: true,
        },
      }),
    ]);
    const emailByAuthUserId = new Map(
      identities.map((identity) => [identity.authUserId, identity.email]),
    );
    const emails = [...emailByAuthUserId.values()].filter(
      (email): email is string => Boolean(email),
    );
    const [resetEmails, lockedSeconds] = await Promise.all([
      emails.length === 0
        ? []
        : this.prisma.emailOutbox.findMany({
            where: {
              template: 'PASSWORD_RESET',
              toAddress: { in: emails },
              createdAt: { gte: new Date(now - DAY_MS) },
            },
            orderBy: { createdAt: 'desc' },
            select: {
              toAddress: true,
              status: true,
              attempts: true,
              createdAt: true,
              sentAt: true,
            },
          }),
      Promise.all(emails.map((email) => this.loginAttempts.peek(email))),
    ]);
    const lockedSecondsByEmail = new Map(
      emails.map((email, index) => [email, lockedSeconds[index]]),
    );
    const lastResetByEmail = new Map<
      string,
      RestaurantDetailStaffResetEmailDto
    >();

    for (const row of resetEmails) {
      const key = row.toAddress.toLowerCase();

      if (!lastResetByEmail.has(key)) {
        lastResetByEmail.set(key, {
          status: row.status,
          attempts: row.attempts,
          createdAt: row.createdAt.toISOString(),
          sentAt: row.sentAt?.toISOString() ?? null,
        });
      }
    }

    const lastActiveByStaffId = new Map(
      sessions.map((row) => [row.profileId, row._max.issuedAt]),
    );
    const resetCountByAuthUserId = new Map(
      resetCounts.map((row) => [row.authUserId, row._count._all]),
    );
    const devicesByStaffId = new Map<
      string,
      RestaurantDetailResponseDto['staff'][number]['pushDevices']
    >();

    for (const device of devices) {
      devicesByStaffId.set(device.staffUserId, [
        ...(devicesByStaffId.get(device.staffUserId) ?? []),
        {
          platform: device.platform,
          soundEnabled: device.soundEnabled,
          lastSeenAt: device.lastSeenAt.toISOString(),
        },
      ]);
    }

    const branchStatusById = new Map(
      restaurant.branches.map((branch) => [branch.id, branch.status]),
    );
    const activeBranches = restaurant.branches.filter(
      (branch) => branch.status === BranchStatus.ACTIVE,
    ).length;
    const isOwner = (
      branchRoles: Array<{ branchId: string; role: Role }>,
    ): boolean => {
      const adminBranchIds = new Set(
        branchRoles
          .filter((branchRole) => branchRole.role === Role.ADMIN)
          .map((branchRole) => branchRole.branchId),
      );

      return isOwnerOfAllBranches({
        adminBranches: adminBranchIds.size,
        activeAdminBranches: [...adminBranchIds].filter(
          (branchId) => branchStatusById.get(branchId) === BranchStatus.ACTIVE,
        ).length,
        activeBranches,
      });
    };

    this.logger.log({
      event: 'platform.restaurant.read',
      platformAdminId,
      restaurantId: restaurant.id,
      route: READ_ROUTE,
    });

    return {
      restaurantId: restaurant.id,
      name: restaurant.name,
      legalName: restaurant.legalName,
      taxId: restaurant.taxId,
      contactPhone: restaurant.contactPhone,
      businessActivity: restaurant.businessActivity,
      legalAddress: restaurant.legalAddress,
      legalCommune: restaurant.legalCommune,
      legalCity: restaurant.legalCity,
      economicActivityCode: restaurant.economicActivityCode,
      slug: restaurant.slug,
      branchQuota: restaurant.branchQuota,
      branchCount: restaurant.branches.length,
      platformFeeBps: feeBpsForPeriod(
        currentFeePeriod(restaurant.timezone),
        restaurant.platformFeeBps,
        restaurant.feeRates,
      ),
      platformFeeNextMonth: nextFeePeriod(restaurant.timezone),
      platformFeeScheduledBps: scheduledFeeBps(restaurant),
      status: restaurant.status,
      country: restaurant.country,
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
      staff: restaurant.staffUsers.map((staffUser) => {
        const email = emailByAuthUserId.get(staffUser.authUserId) ?? null;

        return {
          staffUserId: staffUser.id,
          email,
          firstName: staffUser.firstName,
          lastName: staffUser.lastName,
          status: staffUser.status,
          branchRoles: staffUser.branchRoles.map((branchRole) => ({
            branchId: branchRole.branchId,
            branchName: branchRole.branch.name,
            role: branchRole.role,
          })),
          isRestaurantOwner: isOwner(staffUser.branchRoles),
          hasPin: Boolean(staffUser.pinHash),
          pinLockedUntil: futureIso(staffUser.pinLockedUntil, now),
          approvalPinLockedUntil: futureIso(
            staffUser.approvalPinLockedUntil,
            now,
          ),
          emailLoginLockedSeconds: email
            ? (lockedSecondsByEmail.get(email) ?? 0)
            : 0,
          lastActiveAt:
            lastActiveByStaffId.get(staffUser.id)?.toISOString() ?? null,
          lastResetEmail: email
            ? (lastResetByEmail.get(email.toLowerCase()) ?? null)
            : null,
          resetRequestsLastHour:
            resetCountByAuthUserId.get(staffUser.authUserId) ?? 0,
          pushDevices: devicesByStaffId.get(staffUser.id) ?? [],
        };
      }),
    };
  }
}
