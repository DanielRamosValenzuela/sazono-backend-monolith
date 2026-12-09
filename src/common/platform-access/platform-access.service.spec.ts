import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import type { PrismaService } from '../prisma/prisma.service';
import {
  PLATFORM_ACCESS_CACHE_TTL_MS,
  PLATFORM_OWNER_REQUIRED_CODE,
  PlatformAccessService,
  platformOwnerRequiredError,
} from './platform-access.service';

describe('PlatformAccessService', () => {
  const findFirst = jest.fn();
  const prisma = {
    platformAdmin: { findFirst },
  } as unknown as PrismaService;
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.PLATFORM_ADMIN,
    profileId: 'admin-1',
  };
  let service: PlatformAccessService;

  beforeEach(() => {
    jest.useFakeTimers();
    findFirst.mockReset();
    service = new PlatformAccessService(prisma, new InMemoryCacheStore());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('allows an active OWNER and looks the admin up by id and auth user', async () => {
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'admin-1', authUserId: 'auth-1' },
      select: { status: true, role: true },
    });
  });

  it('denies an active SUPPORT admin', async () => {
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.SUPPORT,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(false);
  });

  it.each([PlatformAdminStatus.DISABLED, PlatformAdminStatus.INVITED])(
    'denies an OWNER whose status is %s',
    async (status) => {
      findFirst.mockResolvedValue({ status, role: PlatformRole.OWNER });

      await expect(service.isActiveOwner(authUser)).resolves.toBe(false);
    },
  );

  it('denies a profile that no longer exists', async () => {
    findFirst.mockResolvedValue(null);

    await expect(service.isActiveOwner(authUser)).resolves.toBe(false);
  });

  it('ignores the JWT role claim and trusts only the database', async () => {
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.SUPPORT,
    });

    await expect(
      service.isActiveOwner({
        ...authUser,
        platformRole: PlatformRole.OWNER,
      }),
    ).resolves.toBe(false);
  });

  it('allows a legacy token without the platformRole claim when the database says OWNER', async () => {
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
  });

  it('denies staff profiles without touching the database', async () => {
    await expect(
      service.isActiveOwner({
        ...authUser,
        profileType: LoginProfileType.STAFF,
        restaurantId: 'restaurant-1',
      }),
    ).resolves.toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('caches the answer for the TTL and queries again afterwards', async () => {
    findFirst.mockResolvedValue({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });

    await service.isActiveOwner(authUser);
    await service.isActiveOwner(authUser);
    expect(findFirst).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(PLATFORM_ACCESS_CACHE_TTL_MS + 1);
    await service.isActiveOwner(authUser);

    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('notices a demotion once the cache expires', async () => {
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.SUPPORT,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
    jest.advanceTimersByTime(PLATFORM_ACCESS_CACHE_TTL_MS + 1);

    await expect(service.isActiveOwner(authUser)).resolves.toBe(false);
  });

  it('notices a demotion immediately after invalidate', async () => {
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.DISABLED,
      role: PlatformRole.OWNER,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
    await service.invalidate('admin-1');

    await expect(service.isActiveOwner(authUser)).resolves.toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('keeps each admin in its own cache entry', async () => {
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.SUPPORT,
    });

    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
    await expect(
      service.isActiveOwner({
        ...authUser,
        sub: 'auth-2',
        profileId: 'admin-2',
      }),
    ).resolves.toBe(false);
  });

  it('does not cache a failed lookup', async () => {
    findFirst.mockRejectedValueOnce(new Error('db down'));
    findFirst.mockResolvedValueOnce({
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    });

    await expect(service.isActiveOwner(authUser)).rejects.toThrow('db down');
    await expect(service.isActiveOwner(authUser)).resolves.toBe(true);
  });

  it('builds a 403 with the domain code and a Spanish message', () => {
    const error = platformOwnerRequiredError();

    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({
      statusCode: 403,
      code: PLATFORM_OWNER_REQUIRED_CODE,
      error: 'Forbidden',
      message: expect.stringContaining('propietario') as unknown,
    });
  });
});
