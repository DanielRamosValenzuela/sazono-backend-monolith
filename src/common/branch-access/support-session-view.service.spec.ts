import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { BranchStatus, PlatformAdminStatus, Role } from '@prisma/client';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';
import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import type { PrismaService } from '../prisma/prisma.service';
import {
  SUPPORT_PROFILE_LAST_NAME,
  SUPPORT_VIEW_CACHE_TTL_MS,
  SupportSessionViewService,
} from './support-session-view.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const ADMIN_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const BRANCH_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BRANCH_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let counter = 0;

function tokenFor(overrides: Partial<JwtPayload> = {}): JwtPayload {
  const sessionId = `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

  return {
    sub: 'auth-user-1',
    profileType: LoginProfileType.STAFF,
    profileId: sessionId,
    restaurantId: RESTAURANT_ID,
    sid: sessionId,
    imp: { sessionId, platformAdminId: ADMIN_ID },
    ...overrides,
  };
}

describe('SupportSessionViewService', () => {
  const findFirst = jest.fn();
  const prisma = {
    supportSession: { findFirst },
  } as unknown as PrismaService;
  let service: SupportSessionViewService;
  let expiresAt: Date;

  const row = (sessionId: string) => ({
    id: sessionId,
    expiresAt,
    platformAdmin: { firstName: 'Camila' },
    restaurant: {
      name: 'Casa Sur',
      slug: 'casa-sur',
      branches: [
        { id: BRANCH_A, name: 'Centro', status: BranchStatus.ACTIVE },
        { id: BRANCH_B, name: 'Playa', status: BranchStatus.INACTIVE },
      ],
    },
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
    expiresAt = new Date('2026-12-09T12:30:00.000Z');
    findFirst.mockReset();
    service = new SupportSessionViewService(prisma, new InMemoryCacheStore());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('loads a live session of the token restaurant with an active operator', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValue(row(token.profileId));

    const view = await service.resolve(token);

    expect(view).toEqual({
      sessionId: token.profileId,
      restaurantId: RESTAURANT_ID,
      restaurantName: 'Casa Sur',
      restaurantSlug: 'casa-sur',
      operatorFirstName: 'Camila',
      expiresAt: '2026-12-09T12:30:00.000Z',
      branches: [
        { id: BRANCH_A, name: 'Centro', status: BranchStatus.ACTIVE },
        { id: BRANCH_B, name: 'Playa', status: BranchStatus.INACTIVE },
      ],
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: token.profileId,
          platformAdminId: ADMIN_ID,
          restaurantId: RESTAURANT_ID,
          endedAt: null,
          expiresAt: { gt: new Date('2026-12-09T12:00:00.000Z') },
          platformAdmin: { status: PlatformAdminStatus.ACTIVE },
        },
      }),
    );
  });

  it('reuses the answer for 20 seconds and asks the database again after that', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValue(row(token.profileId));

    await service.resolve(token);
    await service.resolve(token);
    expect(findFirst).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(SUPPORT_VIEW_CACHE_TTL_MS + 1);
    await service.resolve(token);

    expect(SUPPORT_VIEW_CACHE_TTL_MS).toBe(20_000);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('answers 401 SUPPORT_SESSION_ENDED when the session is gone, ended, expired or revoked', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValue(null);

    let caught: unknown;

    try {
      await service.resolve(token);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnauthorizedException);
    expect((caught as UnauthorizedException).getResponse()).toMatchObject({
      statusCode: 401,
      code: 'SUPPORT_SESSION_ENDED',
    });
  });

  it('stops serving a cached view once its own expiry passes', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValue({
      ...row(token.profileId),
      expiresAt: new Date('2026-12-09T12:00:10.000Z'),
    });

    await service.resolve(token);
    jest.advanceTimersByTime(11_000);

    await expect(service.resolve(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it('forgets the cached view on invalidate so an ended session dies at once', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValueOnce(row(token.profileId));
    await service.resolve(token);

    findFirst.mockResolvedValueOnce(null);
    await service.invalidate(token.profileId);

    await expect(service.resolve(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it.each([
    ['without imp', { imp: undefined }],
    ['without restaurantId', { restaurantId: undefined }],
    [
      'for a platform admin token',
      { profileType: LoginProfileType.PLATFORM_ADMIN },
    ],
  ])('refuses %s without touching the database', async (_label, override) => {
    await expect(
      service.resolve(tokenFor(override as Partial<JwtPayload>)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('builds the synthetic staff profile with viewAs', async () => {
    const token = tokenFor();

    findFirst.mockResolvedValue(row(token.profileId));

    const profile = await service.profile(token);

    expect(profile).toEqual({
      authIdentityId: 'auth-user-1',
      profileType: LoginProfileType.STAFF,
      profileId: token.profileId,
      email: '',
      firstName: 'Camila',
      lastName: SUPPORT_PROFILE_LAST_NAME,
      restaurantId: RESTAURANT_ID,
      restaurantSlug: 'casa-sur',
      hasPin: false,
      isRestaurantOwner: true,
      branchRoles: [
        {
          branchId: BRANCH_A,
          branchName: 'Centro',
          role: Role.ADMIN,
          branchStatus: BranchStatus.ACTIVE,
        },
        {
          branchId: BRANCH_B,
          branchName: 'Playa',
          role: Role.ADMIN,
          branchStatus: BranchStatus.INACTIVE,
        },
      ],
      viewAs: {
        sessionId: token.profileId,
        restaurantName: 'Casa Sur',
        operatorFirstName: 'Camila',
        expiresAt: '2026-12-09T12:30:00.000Z',
        readOnly: true,
      },
    });
    expect(SUPPORT_PROFILE_LAST_NAME).toBe('Soporte Sazono');
  });
});
