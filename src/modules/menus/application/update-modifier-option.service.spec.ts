import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { UpdateModifierOptionService } from './update-modifier-option.service';

describe('UpdateModifierOptionService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const findUniqueMock = jest.fn();
  const updateMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const prisma = {
    modifierOption: { findUnique: findUniqueMock, update: updateMock },
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const service = new UpdateModifierOptionService(prisma, branchAccessService);

  const storedOption = {
    id: 'option-1',
    modifierGroupId: 'group-1',
    name: 'Papas',
    priceDelta: 1000,
    isAvailable: true,
    sortOrder: 0,
    imagePath: null,
    modifierGroup: { id: 'group-1', branchId: 'branch-1' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue(undefined);
    findUniqueMock.mockResolvedValue(storedOption);
    updateMock.mockImplementation(({ data }: { data: object }) => ({
      ...storedOption,
      ...data,
    }));
  });

  it('rejects an unknown option', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing', { name: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('keeps the ADMIN-only branch check', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'option-1', { priceDelta: '1500' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining(['ADMIN']),
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('patches only the fields that were sent', async () => {
    await service.execute(authUser, 'option-1', {
      name: ' Papas rústicas ',
      priceDelta: '1500',
    });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { name: 'Papas rústicas', priceDelta: '1500' },
    });
  });

  it('switches an option off and on without touching the rest', async () => {
    await service.execute(authUser, 'option-1', { isAvailable: false });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { isAvailable: false },
    });
  });
});
