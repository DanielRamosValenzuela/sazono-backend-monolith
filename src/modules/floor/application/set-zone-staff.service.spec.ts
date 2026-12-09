import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { SetZoneStaffService } from './set-zone-staff.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

describe('SetZoneStaffService', () => {
  const findUniqueZoneMock = jest.fn();
  const findManyRolesMock = jest.fn();
  const transactionMock = jest.fn();
  const queryRawMock = jest.fn();
  const findManyZoneStaffMock = jest.fn();
  const deleteManyMock = jest.fn();
  const createManyMock = jest.fn();
  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;
  const callOrder: string[] = [];
  const prisma = {
    tableZone: {
      findUnique: findUniqueZoneMock,
    },
    staffUserBranchRole: {
      findMany: findManyRolesMock,
    },
    staffUserZone: {
      deleteMany: deleteManyMock,
      createMany: createManyMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  let service: SetZoneStaffService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    findUniqueZoneMock.mockResolvedValue({
      id: 'zone-1',
      branchId: 'branch-1',
      name: 'Terraza',
      tables: [],
      staffMembers: [{ staffUserId: 'staff-2' }],
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-supervisor',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    callOrder.length = 0;
    queryRawMock.mockImplementation(() => {
      callOrder.push('lock');
      return Promise.resolve([{ id: 'zone-1' }]);
    });
    deleteManyMock.mockImplementation(() => {
      callOrder.push('deleteMany');
      return Promise.resolve({ count: 1 });
    });
    createManyMock.mockImplementation(() => {
      callOrder.push('createMany');
      return Promise.resolve({ count: 1 });
    });
    findManyZoneStaffMock.mockResolvedValue([{ staffUserId: 'staff-old' }]);
    auditRecordMock.mockImplementation(() => {
      callOrder.push('audit');
      return Promise.resolve();
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: queryRawMock,
          staffUserZone: {
            findMany: findManyZoneStaffMock,
            deleteMany: deleteManyMock,
            createMany: createManyMock,
          },
        }),
    );
    service = new SetZoneStaffService(
      prisma,
      branchAccessService,
      auditService,
    );
  });

  it('replaces the staff membership of a zone', async () => {
    findManyRolesMock.mockResolvedValue([{ staffUserId: 'staff-2' }]);

    const result = await service.execute(authUser, 'zone-1', {
      staffUserIds: ['staff-2'],
    });

    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { zoneId: 'zone-1' },
    });
    expect(createManyMock).toHaveBeenCalledWith({
      data: [{ staffUserId: 'staff-2', zoneId: 'zone-1' }],
    });
    expect(callOrder).toEqual(['lock', 'deleteMany', 'createMany', 'audit']);
    expect(result.staffUserIds).toEqual(['staff-2']);
  });

  it('audits who changed the staff of a zone with the before and after members', async () => {
    findManyRolesMock.mockResolvedValue([{ staffUserId: 'staff-2' }]);

    await service.execute(authUser, 'zone-1', { staffUserIds: ['staff-2'] });

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: 'staff-supervisor',
        actorRole: Role.SUPERVISOR,
        action: 'TABLE_ZONE_STAFF_CHANGED',
        entityType: 'TableZone',
        entityId: 'zone-1',
        before: { name: 'Terraza', staffUserIds: ['staff-old'] },
        after: { name: 'Terraza', staffUserIds: ['staff-2'] },
      }),
    );
  });

  it('does not audit a save that leaves the zone staff as it was', async () => {
    findManyRolesMock.mockResolvedValue([{ staffUserId: 'staff-old' }]);

    await service.execute(authUser, 'zone-1', {
      staffUserIds: ['staff-old'],
    });

    expect(createManyMock).toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('answers 404 without touching the membership when the zone vanished before the lock', async () => {
    findManyRolesMock.mockResolvedValue([{ staffUserId: 'staff-2' }]);
    queryRawMock.mockResolvedValue([]);

    await expect(
      service.execute(authUser, 'zone-1', { staffUserIds: ['staff-2'] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
  });

  it('answers 404 when the zone is deleted right after the replace', async () => {
    findManyRolesMock.mockResolvedValue([{ staffUserId: 'staff-2' }]);
    findUniqueZoneMock
      .mockResolvedValueOnce({ id: 'zone-1', branchId: 'branch-1' })
      .mockResolvedValueOnce(null);

    await expect(
      service.execute(authUser, 'zone-1', { staffUserIds: ['staff-2'] }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects assigning a staff member without an active operative role in the branch', async () => {
    findManyRolesMock.mockResolvedValue([]);

    await expect(
      service.execute(authUser, 'zone-1', {
        staffUserIds: ['staff-inactive'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
