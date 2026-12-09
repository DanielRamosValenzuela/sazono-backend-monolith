import { ConflictException } from '@nestjs/common';
import {
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { CreatePreparationStationService } from './create-preparation-station.service';

describe('CreatePreparationStationService', () => {
  const stationFindFirstMock = jest.fn();
  const stationCreateMock = jest.fn();
  const auditRecordMock = jest.fn();
  const prisma = {
    preparationStation: {
      findFirst: stationFindFirstMock,
      create: stationCreateMock,
    },
    $transaction: (callback: (tx: unknown) => unknown) =>
      callback({ preparationStation: { create: stationCreateMock } }),
  } as unknown as PrismaService;
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: CreatePreparationStationService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreatePreparationStationService(
      prisma,
      branchAccessService,
      auditService,
    );
    ensureAccessMock.mockResolvedValue({
      restaurantId: 'restaurant-1',
      staffUserId: 'staff-admin',
      roles: ['ADMIN'],
    });
    stationFindFirstMock.mockResolvedValue(null);
  });

  it('creates an active station and audits who created it', async () => {
    stationCreateMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Barra',
      stationType: PreparationStationType.BAR,
      status: PreparationStationStatus.ACTIVE,
    });

    const result = await service.execute(authUser, {
      branchId: 'branch-1',
      name: '  Barra  ',
      stationType: PreparationStationType.BAR,
    });

    expect(stationCreateMock).toHaveBeenCalledWith({
      data: {
        branchId: 'branch-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
    });
    expect(result.name).toBe('Barra');
    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-admin',
      actorRole: 'ADMIN',
      action: 'PREPARATION_STATION_CREATED',
      entityType: 'PreparationStation',
      entityId: 'station-1',
      after: {
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
    });
  });

  it('answers 409 without creating or auditing a duplicated name', async () => {
    stationFindFirstMock.mockResolvedValue({ id: 'station-2' });

    await expect(
      service.execute(authUser, {
        branchId: 'branch-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(stationCreateMock).not.toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });
});
