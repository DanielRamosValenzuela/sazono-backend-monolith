import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { BranchStatus, Role } from '@prisma/client';
import { SUPPORT_SESSION_STAFF_ID } from '../../modules/auth/application/impersonation';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';
import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import type { PrismaService } from '../prisma/prisma.service';
import { BranchAccessService } from './branch-access.service';
import { SupportSessionViewService } from './support-session-view.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const ADMIN_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const BRANCH_ACTIVE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BRANCH_INACTIVE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOREIGN_BRANCH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

let counter = 0;

function supportToken(): JwtPayload {
  const sessionId = `10000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

  return {
    sub: 'auth-user-1',
    profileType: LoginProfileType.STAFF,
    profileId: sessionId,
    restaurantId: RESTAURANT_ID,
    sid: sessionId,
    imp: { sessionId, platformAdminId: ADMIN_ID },
  };
}

describe('BranchAccessService with a support session token', () => {
  const supportSessionFindFirst = jest.fn();
  const staffUserFindFirst = jest.fn();
  const staffUserFindUnique = jest.fn();
  const prisma = {
    supportSession: { findFirst: supportSessionFindFirst },
    staffUser: {
      findFirst: staffUserFindFirst,
      findUnique: staffUserFindUnique,
      findMany: jest.fn(),
    },
  } as unknown as PrismaService;
  let service: BranchAccessService;

  const liveSession = (sessionId: string) => ({
    id: sessionId,
    expiresAt: new Date(Date.now() + 25 * 60_000),
    platformAdmin: { firstName: 'Camila' },
    restaurant: {
      name: 'Casa Sur',
      slug: 'casa-sur',
      branches: [
        { id: BRANCH_ACTIVE, name: 'Centro', status: BranchStatus.ACTIVE },
        { id: BRANCH_INACTIVE, name: 'Playa', status: BranchStatus.INACTIVE },
      ],
    },
  });

  beforeEach(() => {
    supportSessionFindFirst.mockReset();
    staffUserFindFirst.mockReset();
    staffUserFindUnique.mockReset();
    const cache = new InMemoryCacheStore();

    service = new BranchAccessService(
      prisma,
      cache,
      new SupportSessionViewService(prisma, cache),
    );
  });

  describe('ensureAccess', () => {
    it('returns a synthetic ADMIN context without reading staff_users', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      await expect(
        service.ensureAccess(token, BRANCH_ACTIVE, [Role.ADMIN]),
      ).resolves.toEqual({
        staffUserId: SUPPORT_SESSION_STAFF_ID,
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ACTIVE,
        roles: [Role.ADMIN],
      });
      expect(staffUserFindFirst).not.toHaveBeenCalled();
      expect(staffUserFindUnique).not.toHaveBeenCalled();
    });

    it('accepts any allowed role list that includes ADMIN', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      await expect(
        service.ensureAccess(token, BRANCH_ACTIVE, [
          Role.SUPERVISOR,
          Role.ADMIN,
        ]),
      ).resolves.toMatchObject({ roles: [Role.ADMIN] });
    });

    it('does not turn the session into a waiter, cashier or kitchen user', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      await expect(
        service.ensureAccess(token, BRANCH_ACTIVE, [
          Role.WAITER,
          Role.CASHIER,
          Role.KITCHEN,
        ]),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('views inactive branches too', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      await expect(
        service.ensureAccess(token, BRANCH_INACTIVE, [Role.ADMIN]),
      ).resolves.toMatchObject({ branchId: BRANCH_INACTIVE });
    });

    it('rejects a branch that belongs to another restaurant', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      await expect(
        service.ensureAccess(token, FOREIGN_BRANCH, [Role.ADMIN]),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects with 401 SUPPORT_SESSION_ENDED once the session is not live', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(null);

      let caught: unknown;

      try {
        await service.ensureAccess(token, BRANCH_ACTIVE, [Role.ADMIN]);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(UnauthorizedException);
      expect((caught as UnauthorizedException).getResponse()).toMatchObject({
        code: 'SUPPORT_SESSION_ENDED',
      });
      expect(staffUserFindFirst).not.toHaveBeenCalled();
    });

    it('invalidateSupportSession makes the next call hit the database', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValueOnce(
        liveSession(token.profileId),
      );
      await service.ensureAccess(token, BRANCH_ACTIVE, [Role.ADMIN]);
      await service.ensureAccess(token, BRANCH_ACTIVE, [Role.ADMIN]);
      expect(supportSessionFindFirst).toHaveBeenCalledTimes(1);

      supportSessionFindFirst.mockResolvedValueOnce(null);
      await service.invalidateSupportSession(token.profileId);

      await expect(
        service.ensureAccess(token, BRANCH_ACTIVE, [Role.ADMIN]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('getStaffContext', () => {
    it('returns ADMIN of every branch and owner of the restaurant', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(liveSession(token.profileId));

      const context = await service.getStaffContext(token);

      expect(context).toEqual({
        staffUserId: SUPPORT_SESSION_STAFF_ID,
        restaurantId: RESTAURANT_ID,
        memberBranchIds: new Set([BRANCH_ACTIVE, BRANCH_INACTIVE]),
        adminBranchIds: new Set([BRANCH_ACTIVE, BRANCH_INACTIVE]),
        roles: new Set([Role.ADMIN]),
        isRestaurantOwner: true,
      });
      expect(staffUserFindFirst).not.toHaveBeenCalled();
    });

    it('rejects an ended session with 401 SUPPORT_SESSION_ENDED', async () => {
      const token = supportToken();

      supportSessionFindFirst.mockResolvedValue(null);

      await expect(service.getStaffContext(token)).rejects.toMatchObject({
        status: 401,
      });
    });
  });

  it('the sentinel staff user id is a valid nil uuid that matches no staff user', () => {
    expect(SUPPORT_SESSION_STAFF_ID).toBe(
      '00000000-0000-0000-0000-000000000000',
    );
  });
});
