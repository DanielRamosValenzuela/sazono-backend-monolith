import { BadRequestException } from '@nestjs/common';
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
  const groupFindUniqueMock = jest.fn();
  const groupUpdateMock = jest.fn();
  const prisma = {
    modifierGroup: {
      findUnique: groupFindUniqueMock,
      update: groupUpdateMock,
    },
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: jest.fn().mockResolvedValue(undefined),
  } as unknown as BranchAccessService;
  const service = new UpdateModifierGroupService(prisma, branchAccessService);

  const stored = (extra: Record<string, unknown> = {}) => ({
    id: 'group-1',
    branchId: 'branch-1',
    parentOptionId: null,
    parentOption: null,
    name: 'Tipo',
    selectionType: ModifierSelectionType.MANY,
    minSelect: 0,
    maxSelect: null,
    isRequired: false,
    sortOrder: 0,
    options: [],
    ...extra,
  });

  const updateData = () =>
    (groupUpdateMock.mock.calls[0][0] as { data: Record<string, unknown> })
      .data;

  beforeEach(() => {
    jest.clearAllMocks();
    groupUpdateMock.mockImplementation(({ data }: { data: object }) => ({
      ...stored(),
      ...data,
    }));
  });

  it('rejects switching a group with min 2 to single choice', async () => {
    groupFindUniqueMock.mockResolvedValue(stored({ minSelect: 2 }));

    await expect(
      service.execute(authUser, 'group-1', {
        selectionType: ModifierSelectionType.ONE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(groupUpdateMock).not.toHaveBeenCalled();
  });

  it('rejects a maximum above 1 on a stored single-choice group', async () => {
    groupFindUniqueMock.mockResolvedValue(
      stored({ selectionType: ModifierSelectionType.ONE, maxSelect: 1 }),
    );

    await expect(
      service.execute(authUser, 'group-1', { maxSelect: 3 }),
    ).rejects.toThrow('como máximo 1 opción');
    expect(groupUpdateMock).not.toHaveBeenCalled();
  });

  it('rejects a maximum of 0', async () => {
    groupFindUniqueMock.mockResolvedValue(stored());

    await expect(
      service.execute(authUser, 'group-1', { maxSelect: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('normalises a group switched to single choice to maxSelect 1', async () => {
    groupFindUniqueMock.mockResolvedValue(stored({ maxSelect: null }));

    await service.execute(authUser, 'group-1', {
      selectionType: ModifierSelectionType.ONE,
    });

    expect(updateData()).toEqual({
      selectionType: ModifierSelectionType.ONE,
      maxSelect: 1,
    });
  });

  it('ignores the stored maximum when a group is switched to single choice', async () => {
    groupFindUniqueMock.mockResolvedValue(stored({ maxSelect: 4 }));

    await service.execute(authUser, 'group-1', {
      selectionType: ModifierSelectionType.ONE,
    });

    expect(updateData()).toEqual({
      selectionType: ModifierSelectionType.ONE,
      maxSelect: 1,
    });
  });

  it('rejects an explicit maximum above 1 when switching to single choice', async () => {
    groupFindUniqueMock.mockResolvedValue(stored({ maxSelect: 4 }));

    await expect(
      service.execute(authUser, 'group-1', {
        selectionType: ModifierSelectionType.ONE,
        maxSelect: 4,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(groupUpdateMock).not.toHaveBeenCalled();
  });

  it('accepts a valid multiple-choice shape', async () => {
    groupFindUniqueMock.mockResolvedValue(stored());

    await service.execute(authUser, 'group-1', { minSelect: 1, maxSelect: 3 });

    expect(updateData()).toEqual({ minSelect: 1, maxSelect: 3 });
  });

  it('does not re-validate a legacy group when only the name changes', async () => {
    groupFindUniqueMock.mockResolvedValue(
      stored({
        selectionType: ModifierSelectionType.ONE,
        minSelect: 5,
        maxSelect: 5,
      }),
    );

    await service.execute(authUser, 'group-1', { name: ' Nuevo ' });

    expect(updateData()).toEqual({ name: 'Nuevo' });
  });
});
