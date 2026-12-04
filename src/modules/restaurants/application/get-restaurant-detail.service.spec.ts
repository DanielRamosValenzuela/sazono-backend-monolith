import { NotFoundException } from '@nestjs/common';
import { Role, StaffUserStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { GetRestaurantDetailService } from './get-restaurant-detail.service';

describe('GetRestaurantDetailService', () => {
  const findUniqueMock = jest.fn();
  const prisma = {
    restaurant: { findUnique: findUniqueMock },
  } as unknown as PrismaService;

  const getUsersByIdsMock = jest.fn();
  const authProvider = {
    getUsersByIds: getUsersByIdsMock,
  } as unknown as AuthProvider;

  let service: GetRestaurantDetailService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetRestaurantDetailService(prisma, authProvider);
  });

  it('throws NotFoundException when the restaurant does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute('restaurant-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(getUsersByIdsMock).not.toHaveBeenCalled();
  });

  it('resolves every staff email with a single batched lookup', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'restaurant-1',
      name: 'Belifest',
      legalName: null,
      taxId: null,
      businessActivity: null,
      legalAddress: null,
      legalCommune: null,
      legalCity: null,
      economicActivityCode: null,
      slug: 'belifest',
      branchQuota: 1,
      status: 'ACTIVE',
      currency: 'CLP',
      timezone: 'America/Santiago',
      defaultLanguage: 'es',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      branches: [],
      staffUsers: [
        {
          id: 'staff-1',
          authUserId: 'auth-1',
          firstName: 'Ana',
          lastName: 'Diaz',
          status: StaffUserStatus.ACTIVE,
          branchRoles: [
            {
              branchId: 'branch-1',
              role: Role.ADMIN,
              branch: { id: 'branch-1', name: 'Providencia' },
            },
          ],
        },
        {
          id: 'staff-2',
          authUserId: 'auth-2',
          firstName: 'Bruno',
          lastName: 'Perez',
          status: StaffUserStatus.ACTIVE,
          branchRoles: [],
        },
      ],
    });
    getUsersByIdsMock.mockResolvedValue([
      { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
    ]);

    const result = await service.execute('restaurant-1');

    expect(getUsersByIdsMock).toHaveBeenCalledTimes(1);
    expect(getUsersByIdsMock).toHaveBeenCalledWith(['auth-1', 'auth-2']);
    expect(result.staff.map((staff) => staff.email)).toEqual([
      'ana@sazonodemo.cl',
      null,
    ]);
  });

  it('returns the platform fee and the number of existing branches, inactive ones included', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'restaurant-1',
      name: 'Belifest',
      slug: 'belifest',
      branchQuota: 3,
      platformFeeBps: 150,
      status: 'ACTIVE',
      currency: 'CLP',
      timezone: 'America/Santiago',
      defaultLanguage: 'es',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      branches: [
        {
          id: 'branch-1',
          name: 'Providencia',
          address: null,
          status: 'ACTIVE',
        },
        { id: 'branch-2', name: 'Vitacura', address: null, status: 'INACTIVE' },
      ],
      staffUsers: [],
    });
    getUsersByIdsMock.mockResolvedValue([]);

    const result = await service.execute('restaurant-1');

    expect(result.platformFeeBps).toBe(150);
    expect(result.branchCount).toBe(2);
    expect(result.branchQuota).toBe(3);
  });
});
