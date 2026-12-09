import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import { cached, invalidateCached } from '../cache/cached';
import { CACHE_STORE } from '../cache/cache-store';
import type { CacheStore } from '../cache/cache-store';
import { PrismaService } from '../prisma/prisma.service';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';

export const PLATFORM_OWNER_REQUIRED_CODE = 'PLATFORM_OWNER_REQUIRED';
export const PLATFORM_OWNER_REQUIRED_MESSAGE =
  'Esta acción solo la puede hacer un administrador de plataforma con rol propietario.';

export const PLATFORM_ACCESS_CACHE_TTL_MS = 20_000;

const platformOwnerCacheKey = (profileId: string) =>
  `platform-owner:${profileId}`;

export const platformOwnerRequiredError = () =>
  new ForbiddenException({
    statusCode: 403,
    code: PLATFORM_OWNER_REQUIRED_CODE,
    error: 'Forbidden',
    message: PLATFORM_OWNER_REQUIRED_MESSAGE,
  });

@Injectable()
export class PlatformAccessService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  invalidate(profileId: string): Promise<void> {
    return invalidateCached(this.cache, platformOwnerCacheKey(profileId));
  }

  async isActiveOwner(authUser: JwtPayload): Promise<boolean> {
    if (authUser.profileType !== LoginProfileType.PLATFORM_ADMIN) {
      return false;
    }

    return cached(
      this.cache,
      platformOwnerCacheKey(authUser.profileId),
      PLATFORM_ACCESS_CACHE_TTL_MS,
      async () => {
        const admin = await this.prisma.platformAdmin.findFirst({
          where: { id: authUser.profileId, authUserId: authUser.sub },
          select: { status: true, role: true },
        });

        return (
          admin?.status === PlatformAdminStatus.ACTIVE &&
          admin.role === PlatformRole.OWNER
        );
      },
    );
  }
}
