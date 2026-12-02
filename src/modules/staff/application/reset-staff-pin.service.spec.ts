import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ResetStaffPinService } from './reset-staff-pin.service';

describe('ResetStaffPinService', () => {
  const findFirstMock = jest.fn();
  const updateMock = jest.fn().mockResolvedValue({ id: 'staff-1' });
  const transactionClient = { staffUser: { update: updateMock } };
  const transactionMock = jest.fn(
    (callback: (tx: typeof transactionClient) => Promise<void>) =>
      callback(transactionClient),
  );
  const prisma = {
    staffUser: { findFirst: findFirstMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const recordMock = jest.fn().mockResolvedValue(undefined);
  const auditService = { record: recordMock } as unknown as AuditService;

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

  let service: ResetStaffPinService;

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
    service = new ResetStaffPinService(
      prisma,
      branchAccessService,
      auditService,
    );
  });

  it('clears the PIN, its lock counters and audits the reset', async () => {
    await service.execute(authUser, 'staff-1');

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: {
        pinHash: null,
        pinSetAt: null,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
        approvalPinFailedAttempts: 0,
        approvalPinLockedUntil: null,
      },
    });
    expect(recordMock.mock.calls[0][1]).toMatchObject({
      action: 'STAFF_PIN_RESET',
      entityId: 'staff-1',
      actorStaffUserId: 'staff-admin-1',
    });
  });

  it('lets an admin clear their own PIN', async () => {
    findFirstMock.mockResolvedValue(
      target(
        [
          { branchId: 'branch-1', role: Role.ADMIN },
          { branchId: 'branch-2', role: Role.WAITER },
        ],
        'staff-admin-1',
      ),
    );

    await service.execute(authUser, 'staff-admin-1');

    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('keeps users of other branches out of reach', async () => {
    findFirstMock.mockResolvedValueOnce(
      target([{ branchId: 'branch-2', role: Role.WAITER }]),
    );
    await expect(service.execute(authUser, 'staff-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    findFirstMock.mockResolvedValueOnce(
      target([
        { branchId: 'branch-1', role: Role.WAITER },
        { branchId: 'branch-2', role: Role.WAITER },
      ]),
    );
    await expect(service.execute(authUser, 'staff-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(updateMock).not.toHaveBeenCalled();
  });
});
