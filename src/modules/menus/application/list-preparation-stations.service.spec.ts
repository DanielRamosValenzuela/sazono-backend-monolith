import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ListPreparationStationsService } from './list-preparation-stations.service';

describe('ListPreparationStationsService', () => {
  const findManyMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const service = new ListPreparationStationsService(
    {
      preparationStation: { findMany: findManyMock },
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => jest.clearAllMocks());

  it('is readable by admin, supervisor, kitchen and bar but not by waiter or cashier', async () => {
    ensureAccessMock.mockResolvedValue({ roles: [Role.KITCHEN] });
    findManyMock.mockResolvedValue([]);

    await service.execute(authUser, { branchId: 'branch-1' });

    const allowedRoles = ensureAccessMock.mock.calls[0][2] as Role[];
    expect(allowedRoles).toEqual(
      expect.arrayContaining([
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.KITCHEN,
        Role.BAR,
      ]),
    );
    expect(allowedRoles).not.toContain(Role.WAITER);
    expect(allowedRoles).not.toContain(Role.CASHIER);
  });

  it('maps the stations of the requested branch only', async () => {
    ensureAccessMock.mockResolvedValue({ roles: [Role.BAR] });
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
});
