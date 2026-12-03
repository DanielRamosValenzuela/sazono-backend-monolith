import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ModifierSelectionType } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { UpdateModifierGroupService } from './update-modifier-group.service';

describe('UpdateModifierGroupService', () => {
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
    modifierGroup: { findUnique: findUniqueMock, update: updateMock },
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const service = new UpdateModifierGroupService(prisma, branchAccessService);

  const storedGroup = (overrides: Record<string, unknown> = {}) => ({
    id: 'group-1',
    branchId: 'branch-1',
    name: 'Salsas',
    selectionType: ModifierSelectionType.MANY,
    minSelect: 0,
    maxSelect: 3,
    isRequired: false,
    sortOrder: 0,
    parentOption: null,
    options: [],
    ...overrides,
  });

  const updatedData = () =>
    (updateMock.mock.calls[0] as [{ data: Record<string, unknown> }])[0].data;

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue(undefined);
    findUniqueMock.mockResolvedValue(storedGroup());
    updateMock.mockImplementation(({ data }: { data: object }) => ({
      ...storedGroup(),
      ...data,
    }));
  });

  it('rejects an unknown group', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing', { name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('keeps the ADMIN-only branch check', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'group-1', { name: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining(['ADMIN']),
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('renames a group without touching the selection bounds', async () => {
    await service.execute(authUser, 'group-1', { name: '  Salsas nuevas ' });

    expect(updatedData()).toEqual({ name: 'Salsas nuevas' });
  });

  it('rejects a maximum lower than the minimum', async () => {
    await expect(
      service.execute(authUser, 'group-1', { minSelect: 3, maxSelect: 2 }),
    ).rejects.toThrow('El máximo de selecciones no puede ser menor');
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rejects raising the minimum above the stored maximum', async () => {
    await expect(
      service.execute(authUser, 'group-1', { minSelect: 4 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('clears the maximum when null is sent', async () => {
    await service.execute(authUser, 'group-1', {
      maxSelect: null as unknown as undefined,
    });

    expect(updatedData()).toEqual({ minSelect: 0, maxSelect: null });
  });

  it('stores a new maximum for a multiple choice group', async () => {
    await service.execute(authUser, 'group-1', { minSelect: 1, maxSelect: 2 });

    expect(updatedData()).toEqual({ minSelect: 1, maxSelect: 2 });
  });

  it('forces single choice groups to a maximum of one and a minimum of at most one', async () => {
    await service.execute(authUser, 'group-1', {
      selectionType: ModifierSelectionType.ONE,
      minSelect: 2,
    });

    expect(updatedData()).toEqual({
      selectionType: ModifierSelectionType.ONE,
      minSelect: 1,
      maxSelect: 1,
    });
  });

  it('turning a single choice group into a multiple one keeps the sent maximum', async () => {
    findUniqueMock.mockResolvedValue(
      storedGroup({
        selectionType: ModifierSelectionType.ONE,
        maxSelect: 1,
      }),
    );

    await service.execute(authUser, 'group-1', {
      selectionType: ModifierSelectionType.MANY,
      maxSelect: null as unknown as undefined,
    });

    expect(updatedData()).toEqual({
      selectionType: ModifierSelectionType.MANY,
      minSelect: 0,
      maxSelect: null,
    });
  });

  it('does not rewrite the bounds of a single choice group when only flags change', async () => {
    findUniqueMock.mockResolvedValue(
      storedGroup({
        selectionType: ModifierSelectionType.ONE,
        maxSelect: null,
      }),
    );

    await service.execute(authUser, 'group-1', { isRequired: true });

    expect(updatedData()).toEqual({ isRequired: true });
  });
});
