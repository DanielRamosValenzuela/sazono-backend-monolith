import { Role } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ListPreparationStationsService } from './list-preparation-stations.service';

describe('ListPreparationStationsService', () => {
  const findManyMock = jest.fn();
  const prisma = {
    preparationStation: { findMany: findManyMock },
  } as unknown as PrismaService;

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

  let service: ListPreparationStationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListPreparationStationsService(prisma, branchAccessService);
  });

  it('lets the roles that operate the kitchen board read the stations', async () => {
    ensureAccessMock.mockResolvedValue({});
    findManyMock.mockResolvedValue([
      {
        id: 'station-1',
        branchId: 'branch-1',
        name: 'Barra',
        stationType: 'BAR',
        status: 'ACTIVE',
      },
    ]);

    const result = await service.execute(authUser, { branchId: 'branch-1' });

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.KITCHEN,
      Role.BAR,
    ]);
    expect(findManyMock).toHaveBeenCalledWith({
      where: { branchId: 'branch-1' },
      orderBy: [{ name: 'asc' }],
    });
    expect(result).toEqual([
      {
        preparationStationId: 'station-1',
        branchId: 'branch-1',
        name: 'Barra',
        stationType: 'BAR',
        status: 'ACTIVE',
      },
    ]);
  });

  it('propagates the access error for roles outside the allowed set', async () => {
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).rejects.toThrow('forbidden');
    expect(findManyMock).not.toHaveBeenCalled();
  });
});
