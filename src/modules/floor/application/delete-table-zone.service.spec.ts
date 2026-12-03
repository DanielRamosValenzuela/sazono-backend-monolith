import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteTableZoneService } from './delete-table-zone.service';

describe('DeleteTableZoneService', () => {
  const findUniqueMock = jest.fn();
  const queryRawMock = jest.fn();
  const deleteMock = jest.fn();
  const transactionMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const service = new DeleteTableZoneService(
    {
      tableZone: { findUnique: findUniqueMock },
      $transaction: transactionMock,
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    findUniqueMock.mockResolvedValue({ id: 'zone-1', branchId: 'branch-1' });
    ensureAccessMock.mockResolvedValue({});
    queryRawMock.mockResolvedValue([{ id: 'zone-1' }]);
    deleteMock.mockResolvedValue({});
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: queryRawMock,
          tableZone: { delete: deleteMock },
        }),
    );
  });

  it('locks the zone and deletes it', async () => {
    await service.execute(authUser, 'zone-1');

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith({ where: { id: 'zone-1' } });
  });

  it('answers 404 instead of a raw 500 when a concurrent delete won the race', async () => {
    queryRawMock.mockResolvedValue([]);

    await expect(service.execute(authUser, 'zone-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown zone before opening a transaction', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'zone-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
