import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { BranchStatus, PlatformAdminStatus, Role } from '@prisma/client';
import { supportSessionEndedError } from '../../modules/auth/application/impersonation.errors';
import type { AuthenticatedProfileDto } from '../../modules/auth/dto/auth-response.dto';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';
import { cached, invalidateCached } from '../cache/cached';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { PrismaService } from '../prisma/prisma.service';

export const SUPPORT_VIEW_CACHE_TTL_MS = 20_000;
export const SUPPORT_PROFILE_LAST_NAME = 'Soporte Sazono';

export type SupportView = {
  sessionId: string;
  restaurantId: string;
  restaurantName: string;
  restaurantSlug: string;
  operatorFirstName: string;
  expiresAt: string;
  branches: Array<{ id: string; name: string; status: BranchStatus }>;
};

const supportViewCacheKey = (sessionId: string) =>
  `support-session:${sessionId}`;

@Injectable()
export class SupportSessionViewService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  invalidate(sessionId: string): Promise<void> {
    return invalidateCached(this.cache, supportViewCacheKey(sessionId));
  }

  async resolve(authUser: JwtPayload): Promise<SupportView> {
    const { imp, restaurantId } = authUser;

    if (
      !imp ||
      !restaurantId ||
      authUser.profileType !== LoginProfileType.STAFF
    ) {
      throw new ForbiddenException(
        'Solo una sesión de soporte puede realizar esta accion.',
      );
    }

    const view = await cached(
      this.cache,
      supportViewCacheKey(imp.sessionId),
      SUPPORT_VIEW_CACHE_TTL_MS,
      () => this.load(imp.sessionId, imp.platformAdminId, restaurantId),
    );

    if (!view || new Date(view.expiresAt).getTime() <= Date.now()) {
      throw supportSessionEndedError();
    }

    return view;
  }

  async profile(authUser: JwtPayload): Promise<AuthenticatedProfileDto> {
    const view = await this.resolve(authUser);

    return {
      authIdentityId: authUser.sub,
      profileType: LoginProfileType.STAFF,
      profileId: view.sessionId,
      email: '',
      firstName: view.operatorFirstName,
      lastName: SUPPORT_PROFILE_LAST_NAME,
      restaurantId: view.restaurantId,
      restaurantSlug: view.restaurantSlug,
      hasPin: false,
      isRestaurantOwner: true,
      branchRoles: view.branches.map((branch) => ({
        branchId: branch.id,
        branchName: branch.name,
        role: Role.ADMIN,
        branchStatus: branch.status,
      })),
      viewAs: {
        sessionId: view.sessionId,
        restaurantName: view.restaurantName,
        operatorFirstName: view.operatorFirstName,
        expiresAt: view.expiresAt,
        readOnly: true,
      },
    };
  }

  private async load(
    sessionId: string,
    platformAdminId: string,
    restaurantId: string,
  ): Promise<SupportView | null> {
    const session = await this.prisma.supportSession.findFirst({
      where: {
        id: sessionId,
        platformAdminId,
        restaurantId,
        endedAt: null,
        expiresAt: { gt: new Date() },
        platformAdmin: { status: PlatformAdminStatus.ACTIVE },
      },
      select: {
        id: true,
        expiresAt: true,
        platformAdmin: { select: { firstName: true } },
        restaurant: {
          select: {
            name: true,
            slug: true,
            branches: {
              select: { id: true, name: true, status: true },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            },
          },
        },
      },
    });

    if (!session) {
      return null;
    }

    return {
      sessionId: session.id,
      restaurantId,
      restaurantName: session.restaurant.name,
      restaurantSlug: session.restaurant.slug,
      operatorFirstName: session.platformAdmin.firstName,
      expiresAt: session.expiresAt.toISOString(),
      branches: session.restaurant.branches,
    };
  }
}
