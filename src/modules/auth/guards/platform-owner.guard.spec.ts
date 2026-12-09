import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { PlatformRole } from '@prisma/client';
import type { PlatformAccessService } from '../../../common/platform-access/platform-access.service';
import { LoginProfileType } from '../dto/login.dto';
import { PlatformOwnerGuard } from './platform-owner.guard';

function setup(isActiveOwner: boolean, user?: object) {
  const access = { isActiveOwner: jest.fn().mockResolvedValue(isActiveOwner) };
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  const guard = new PlatformOwnerGuard(
    access as unknown as PlatformAccessService,
  );

  return { guard, context, access };
}

const PLATFORM_USER = {
  sub: 'auth-1',
  profileType: LoginProfileType.PLATFORM_ADMIN,
  profileId: 'admin-1',
  platformRole: PlatformRole.OWNER,
};

describe('PlatformOwnerGuard', () => {
  it('lets an active OWNER through', async () => {
    const { guard, context, access } = setup(true, PLATFORM_USER);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(access.isActiveOwner).toHaveBeenCalledWith(PLATFORM_USER);
  });

  it('rejects a SUPPORT admin with 403 PLATFORM_OWNER_REQUIRED', async () => {
    const { guard, context } = setup(false, {
      ...PLATFORM_USER,
      platformRole: PlatformRole.SUPPORT,
    });

    const error: unknown = await guard.canActivate(context).catch((e) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      statusCode: 403,
      code: 'PLATFORM_OWNER_REQUIRED',
    });
  });

  it('rejects a stale OWNER token when the database says otherwise', async () => {
    const { guard, context } = setup(false, PLATFORM_USER);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'PLATFORM_OWNER_REQUIRED' },
    });
  });

  it('rejects a request without an authenticated user', async () => {
    const { guard, context, access } = setup(true, undefined);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(access.isActiveOwner).not.toHaveBeenCalled();
  });
});
