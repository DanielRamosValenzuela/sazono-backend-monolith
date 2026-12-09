import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { UpdatePreparationStationService } from './update-preparation-station.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

describe('UpdatePreparationStationService', () => {
  const stationFindUniqueMock = jest.fn();
  const stationFindFirstMock = jest.fn();
  const stationUpdateMock = jest.fn();
  const itemFindManyMock = jest.fn();
  const auditRecordMock = jest.fn();
  const prisma = {
    preparationStation: {
      findUnique: stationFindUniqueMock,
      findFirst: stationFindFirstMock,
      update: stationUpdateMock,
    },
    menuItem: { findMany: itemFindManyMock },
    $transaction: (callback: (tx: unknown) => unknown) =>
      callback({ preparationStation: { update: stationUpdateMock } }),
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

  let service: UpdatePreparationStationService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UpdatePreparationStationService(
      prisma,
      branchAccessService,
      auditService,
    );
    itemFindManyMock.mockResolvedValue([]);
  });

  it('audits who changed a station with the before and after values', async () => {
    stationFindUniqueMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    });
    ensureAccessMock.mockResolvedValue({
      restaurantId: 'restaurant-1',
      staffUserId: 'staff-admin',
      roles: ['ADMIN'],
    });
    stationFindFirstMock.mockResolvedValue(null);
    stationUpdateMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Barra',
      stationType: PreparationStationType.BAR,
      status: PreparationStationStatus.ACTIVE,
    });

    await service.execute(authUser, 'station-1', {
      name: 'Barra',
      stationType: PreparationStationType.BAR,
    });

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-admin',
      actorRole: 'ADMIN',
      action: 'PREPARATION_STATION_UPDATED',
      entityType: 'PreparationStation',
      entityId: 'station-1',
      before: {
        name: 'Cocina',
        stationType: PreparationStationType.KITCHEN,
        status: PreparationStationStatus.ACTIVE,
      },
      after: {
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
    });
  });

  it('records nothing when the update is refused', async () => {
    stationFindUniqueMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    });
    ensureAccessMock.mockResolvedValue({ roles: ['ADMIN'] });
    stationFindFirstMock.mockResolvedValue({ id: 'station-2' });

    await expect(
      service.execute(authUser, 'station-1', { name: 'Bar' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  describe('deactivating a station used by the published menu', () => {
    const activeStation = {
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    };

    beforeEach(() => {
      stationFindUniqueMock.mockResolvedValue(activeStation);
      ensureAccessMock.mockResolvedValue({ roles: ['ADMIN'] });
      stationUpdateMock.mockResolvedValue({
        ...activeStation,
        status: PreparationStationStatus.INACTIVE,
      });
    });

    const usedBy = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        name: `Plato ${index + 1}`,
      }));

    it('answers 409 STATION_IN_USE with the count and the first five names', async () => {
      itemFindManyMock.mockResolvedValue(usedBy(7));

      const error = await service
        .execute(authUser, 'station-1', {
          status: PreparationStationStatus.INACTIVE,
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'STATION_IN_USE',
        count: 7,
        items: ['Plato 1', 'Plato 2', 'Plato 3', 'Plato 4', 'Plato 5'],
      });
      expect(stationUpdateMock).not.toHaveBeenCalled();
      expect(itemFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            preparationStationId: 'station-1',
            isAvailable: true,
            menuCategory: { menu: { status: 'PUBLISHED' } },
          },
        }),
      );
    });

    it('deactivates after confirmation without checking usage', async () => {
      itemFindManyMock.mockResolvedValue(usedBy(3));

      const result = await service.execute(authUser, 'station-1', {
        status: PreparationStationStatus.INACTIVE,
        confirm: true,
      });

      expect(result.status).toBe(PreparationStationStatus.INACTIVE);
      expect(itemFindManyMock).not.toHaveBeenCalled();
    });

    it('deactivates when no published item uses the station', async () => {
      const result = await service.execute(authUser, 'station-1', {
        status: PreparationStationStatus.INACTIVE,
      });

      expect(result.status).toBe(PreparationStationStatus.INACTIVE);
    });

    it('never checks usage when activating or renaming', async () => {
      stationFindFirstMock.mockResolvedValue(null);
      stationUpdateMock.mockResolvedValue(activeStation);

      await service.execute(authUser, 'station-1', {
        status: PreparationStationStatus.ACTIVE,
      });
      await service.execute(authUser, 'station-1', { name: 'Cocina 2' });

      expect(itemFindManyMock).not.toHaveBeenCalled();
    });

    it('does not ask again for a station that is already inactive', async () => {
      stationFindUniqueMock.mockResolvedValue({
        ...activeStation,
        status: PreparationStationStatus.INACTIVE,
      });

      await service.execute(authUser, 'station-1', {
        status: PreparationStationStatus.INACTIVE,
      });

      expect(itemFindManyMock).not.toHaveBeenCalled();
    });
  });

  it('renames and deactivates a station', async () => {
    stationFindUniqueMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    });
    ensureAccessMock.mockResolvedValue({ roles: ['ADMIN'] });
    stationFindFirstMock.mockResolvedValue(null);
    stationUpdateMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina Fria',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.INACTIVE,
    });

    const result = await service.execute(authUser, 'station-1', {
      name: 'Cocina Fria',
      status: PreparationStationStatus.INACTIVE,
    });

    expect(result.name).toBe('Cocina Fria');
    expect(result.status).toBe(PreparationStationStatus.INACTIVE);
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      'ADMIN',
    ]);
  });

  it('throws when the station does not exist', async () => {
    stationFindUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing-station', { name: 'X' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ensureAccessMock).not.toHaveBeenCalled();
  });

  it('rejects renaming to a name already used by another station in the branch', async () => {
    stationFindUniqueMock.mockResolvedValue({
      id: 'station-1',
      branchId: 'branch-1',
      name: 'Cocina',
      stationType: PreparationStationType.KITCHEN,
      status: PreparationStationStatus.ACTIVE,
    });
    ensureAccessMock.mockResolvedValue({ roles: ['ADMIN'] });
    stationFindFirstMock.mockResolvedValue({ id: 'station-2' });

    await expect(
      service.execute(authUser, 'station-1', { name: 'Bar' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(stationUpdateMock).not.toHaveBeenCalled();
  });
});
