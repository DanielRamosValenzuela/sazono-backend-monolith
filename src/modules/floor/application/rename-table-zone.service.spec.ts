import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { RenameTableZoneService } from './rename-table-zone.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

describe('RenameTableZoneService', () => {
  const findUniqueMock = jest.fn();
  const findFirstMock = jest.fn();
  const updateMock = jest.fn();
  const prisma = {
    tableZone: {
      findUnique: findUniqueMock,
      findFirst: findFirstMock,
      update: updateMock,
    },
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

  let service: RenameTableZoneService;

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
    findUniqueMock.mockResolvedValue({ id: 'zone-1', branchId: 'branch-1' });
    findFirstMock.mockResolvedValue(null);
    updateMock.mockResolvedValue({
      id: 'zone-1',
      branchId: 'branch-1',
      name: 'Patio',
      tables: [],
      staffMembers: [],
    });
    service = new RenameTableZoneService(prisma, branchAccessService);
  });

  it('renames the zone', async () => {
    const result = await service.execute(authUser, 'zone-1', { name: 'Patio' });

    expect(result.name).toBe('Patio');
  });

  it('ignores the zone itself when looking for a case-insensitive duplicate', async () => {
    await service.execute(authUser, 'zone-1', { name: 'PATIO' });

    expect(findFirstMock).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
        id: { not: 'zone-1' },
        name: { equals: 'PATIO', mode: 'insensitive' },
      },
      select: { id: true },
    });
  });

  it('rejects a name that only differs by case from another zone', async () => {
    findFirstMock.mockResolvedValue({ id: 'zone-2' });

    await expect(
      service.execute(authUser, 'zone-1', { name: 'terraza' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('maps a unique index race to 409', async () => {
    updateMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.execute(authUser, 'zone-1', { name: 'Patio' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unknown zone', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'zone-9', { name: 'Patio' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
