import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { LoginAttemptsService } from '../../auth/application/login-attempts.service';
import {
  PasswordRejectedError,
  type AuthProvider,
} from '../../auth/application/ports/auth-provider.port';
import type { RefreshSessionService } from '../../auth/application/refresh-session.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ResetStaffPasswordService } from './reset-staff-password.service';

describe('ResetStaffPasswordService', () => {
  const findFirstMock = jest.fn();
  const staffCountMock = jest.fn();
  const platformCountMock = jest.fn();
  const prisma = {
    staffUser: { findFirst: findFirstMock, count: staffCountMock },
    platformAdmin: { count: platformCountMock },
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const recordMock = jest.fn().mockResolvedValue(undefined);
  const auditService = { record: recordMock } as unknown as AuditService;

  const clearAttemptsMock = jest.fn().mockResolvedValue(undefined);
  const loginAttempts = {
    clear: clearAttemptsMock,
  } as unknown as LoginAttemptsService;

  const updatePasswordMock = jest.fn();
  const getUserByIdMock = jest.fn();
  const authProvider = {
    updatePassword: updatePasswordMock,
    getUserById: getUserByIdMock,
  } as unknown as AuthProvider;

  const revokeAllForAuthUserMock = jest.fn();
  const refreshSessions = {
    revokeAllForAuthUser: revokeAllForAuthUserMock,
  } as unknown as RefreshSessionService;

  const authUser = {
    sub: 'auth-admin',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-admin-1',
    restaurantId: 'restaurant-1',
  };

  const target = (
    branchRoles: Array<{ branchId: string; role: Role }>,
    id = 'staff-1',
  ) => ({
    id,
    authUserId: `auth-${id}`,
    restaurantId: 'restaurant-1',
    branchRoles,
  });

  let service: ResetStaffPasswordService;

  beforeEach(() => {
    jest.clearAllMocks();
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-admin-1',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(['branch-1']),
    });
    findFirstMock.mockResolvedValue(
      target([{ branchId: 'branch-1', role: Role.WAITER }]),
    );
    staffCountMock.mockResolvedValue(0);
    platformCountMock.mockResolvedValue(0);
    updatePasswordMock.mockResolvedValue(undefined);
    revokeAllForAuthUserMock.mockResolvedValue(1);
    getUserByIdMock.mockResolvedValue({
      authUserId: 'auth-staff-1',
      email: 'ana@resto.cl',
    });
    service = new ResetStaffPasswordService(
      prisma,
      branchAccessService,
      auditService,
      loginAttempts,
      authProvider,
      refreshSessions,
    );
  });

  it('revokes every session of the identity with PASSWORD_RESET after the password changed and before the audit', async () => {
    const order: string[] = [];
    updatePasswordMock.mockImplementation(() => {
      order.push('updatePassword');
      return Promise.resolve();
    });
    revokeAllForAuthUserMock.mockImplementation(() => {
      order.push('revoke');
      return Promise.resolve(2);
    });
    recordMock.mockImplementationOnce(() => {
      order.push('audit');
      return Promise.resolve();
    });

    await service.execute(authUser, 'staff-1', { newPassword: 'Nueva1234' });

    expect(revokeAllForAuthUserMock).toHaveBeenCalledWith(
      'auth-staff-1',
      'PASSWORD_RESET',
    );
    expect(order).toEqual(['updatePassword', 'revoke', 'audit']);
  });

  it('does not revoke sessions when the provider rejects the password', async () => {
    updatePasswordMock.mockRejectedValueOnce(new PasswordRejectedError('weak'));

    await expect(
      service.execute(authUser, 'staff-1', { newPassword: 'Nueva1234' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(revokeAllForAuthUserMock).not.toHaveBeenCalled();
  });

  it('generates a 12 character temporary password, returns it once and audits without it', async () => {
    const result = await service.execute(authUser, 'staff-1', {});

    expect(result.staffUserId).toBe('staff-1');
    expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(result.temporaryPassword).toMatch(/[a-z]/);
    expect(result.temporaryPassword).toMatch(/[A-Z]/);
    expect(result.temporaryPassword).toMatch(/\d/);
    expect(updatePasswordMock).toHaveBeenCalledTimes(1);
    expect(updatePasswordMock).toHaveBeenCalledWith(
      'auth-staff-1',
      result.temporaryPassword,
    );
    expect(clearAttemptsMock).toHaveBeenCalledWith('ana@resto.cl');

    const audit = recordMock.mock.calls[0][1] as Record<string, unknown>;
    expect(audit).toMatchObject({
      restaurantId: 'restaurant-1',
      actorStaffUserId: 'staff-admin-1',
      action: 'STAFF_PASSWORD_RESET',
      entityType: 'StaffUser',
      entityId: 'staff-1',
      after: { generated: true },
    });
    expect(JSON.stringify(audit)).not.toContain(
      result.temporaryPassword as string,
    );
  });

  it('uses the password typed by the admin and does not echo it back', async () => {
    const result = await service.execute(authUser, 'staff-1', {
      newPassword: 'ClaveElegida9',
    });

    expect(result.temporaryPassword).toBeNull();
    expect(updatePasswordMock).toHaveBeenCalledWith(
      'auth-staff-1',
      'ClaveElegida9',
    );
    expect(recordMock.mock.calls[0][1]).toMatchObject({
      after: { generated: false },
    });
  });

  it('answers 404 for users of another restaurant or out of the admin branches', async () => {
    findFirstMock.mockResolvedValueOnce(null);
    await expect(
      service.execute(authUser, 'staff-x', {}),
    ).rejects.toBeInstanceOf(NotFoundException);

    findFirstMock.mockResolvedValueOnce(
      target([{ branchId: 'branch-2', role: Role.WAITER }]),
    );
    await expect(
      service.execute(authUser, 'staff-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(updatePasswordMock).not.toHaveBeenCalled();
  });

  it('refuses to reset the owner or any user active in a branch the actor does not administer', async () => {
    findFirstMock.mockResolvedValue(
      target([
        { branchId: 'branch-1', role: Role.ADMIN },
        { branchId: 'branch-2', role: Role.ADMIN },
      ]),
    );

    await expect(
      service.execute(authUser, 'staff-owner', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(updatePasswordMock).not.toHaveBeenCalled();
  });

  it('refuses to reset a user without any role and sends the admin to the change-password option for self', async () => {
    findFirstMock.mockResolvedValueOnce(target([]));
    await expect(
      service.execute(authUser, 'staff-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);

    findFirstMock.mockResolvedValueOnce(
      target([{ branchId: 'branch-1', role: Role.ADMIN }], 'staff-admin-1'),
    );
    await expect(
      service.execute(authUser, 'staff-admin-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updatePasswordMock).not.toHaveBeenCalled();
  });

  it.each([
    ['another restaurant', 1, 0],
    ['the platform team', 0, 1],
  ])(
    'refuses to change a shared account that also belongs to %s',
    async (_label, otherRestaurants, platformProfiles) => {
      staffCountMock.mockResolvedValue(otherRestaurants);
      platformCountMock.mockResolvedValue(platformProfiles);

      const error = await service
        .execute(authUser, 'staff-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'STAFF_IDENTITY_SHARED',
      });
      expect(updatePasswordMock).not.toHaveBeenCalled();
    },
  );

  it('maps a password refused by the provider to a stable 400 without auditing', async () => {
    updatePasswordMock.mockRejectedValue(new PasswordRejectedError('weak'));

    const error = await service
      .execute(authUser, 'staff-1', { newPassword: 'ClaveElegida9' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'PASSWORD_REJECTED',
    });
    expect(recordMock).not.toHaveBeenCalled();
  });

  it('requires an ADMIN role somewhere in the restaurant', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-cashier',
      restaurantId: 'restaurant-1',
      adminBranchIds: new Set(),
    });

    await expect(
      service.execute(authUser, 'staff-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
