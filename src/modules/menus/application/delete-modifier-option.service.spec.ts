import { NotFoundException } from '@nestjs/common';
import { MenuStatus } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteModifierOptionService } from './delete-modifier-option.service';

describe('DeleteModifierOptionService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const findUniqueMock = jest.fn();
  const deleteManyMock = jest.fn();
  const linkCountMock = jest.fn();
  const translationDeleteManyMock = jest.fn();
  const transactionMock = jest.fn((operations: Promise<unknown>[]) =>
    Promise.all(operations),
  );
  const prisma = {
    modifierOption: { findUnique: findUniqueMock, deleteMany: deleteManyMock },
    menuItemModifierGroup: { count: linkCountMock },
    translation: { deleteMany: translationDeleteManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const removeMock = jest.fn();
  const supabaseService = {
    adminClient: { storage: { from: jest.fn(() => ({ remove: removeMock })) } },
  } as unknown as SupabaseService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const optionIn = (
    group: {
      optionCount: number;
      isRequired?: boolean;
      minSelect?: number;
      parentOption?: unknown;
    },
    imageUrl: string | null = null,
  ) => ({
    id: 'option-1',
    imageUrl,
    childGroups: [
      {
        id: 'child-group',
        options: [
          {
            id: 'child-option',
            imageUrl:
              'https://cdn.example.com/storage/v1/object/public/menu-media/modifier-options/child-option/def.png',
            childGroups: [],
          },
        ],
      },
    ],
    modifierGroup: {
      id: 'group-1',
      branchId: 'branch-1',
      isRequired: group.isRequired ?? false,
      minSelect: group.minSelect ?? 0,
      parentOption: group.parentOption ?? null,
      _count: { options: group.optionCount },
    },
  });

  let service: DeleteModifierOptionService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeleteModifierOptionService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue(undefined);
    deleteManyMock.mockResolvedValue({ count: 1 });
    translationDeleteManyMock.mockResolvedValue({ count: 0 });
    linkCountMock.mockResolvedValue(0);
    removeMock.mockResolvedValue({ error: null });
  });

  it('deletes an option and removes its image and the images of its sub-groups', async () => {
    findUniqueMock.mockResolvedValue(
      optionIn(
        { optionCount: 3 },
        'https://cdn.example.com/storage/v1/object/public/menu-media/modifier-options/option-1/abc.png',
      ),
    );

    await service.execute(authUser, 'option-1');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      'ADMIN',
    ]);
    expect(deleteManyMock).toHaveBeenCalledWith({ where: { id: 'option-1' } });
    expect(removeMock).toHaveBeenCalledWith([
      'modifier-options/option-1/abc.png',
      'modifier-options/child-option/def.png',
    ]);
    expect(linkCountMock).not.toHaveBeenCalled();
  });

  it('deletes the translations of the option and its sub-tree in the same transaction', async () => {
    findUniqueMock.mockResolvedValue(optionIn({ optionCount: 3 }));

    await service.execute(authUser, 'option-1');

    const where = (
      translationDeleteManyMock.mock.calls[0] as [
        { where: { entityId: { in: string[] } } },
      ]
    )[0].where;

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect([...where.entityId.in].sort()).toEqual(
      ['child-group', 'child-option', 'option-1'].sort(),
    );
    expect(translationDeleteManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      deleteManyMock.mock.invocationCallOrder[0],
    );
  });

  it('allows deleting the last option of an optional group', async () => {
    findUniqueMock.mockResolvedValue(optionIn({ optionCount: 1 }));

    await service.execute(authUser, 'option-1');

    expect(deleteManyMock).toHaveBeenCalled();
    expect(linkCountMock).not.toHaveBeenCalled();
  });

  it('refuses to empty a required group used by the published menu', async () => {
    findUniqueMock.mockResolvedValue(
      optionIn({ optionCount: 1, isRequired: true }),
    );
    linkCountMock.mockResolvedValue(2);

    await expect(service.execute(authUser, 'option-1')).rejects.toMatchObject({
      response: { code: 'MODIFIER_OPTION_REQUIRED' },
    });
    expect(linkCountMock).toHaveBeenCalledWith({
      where: {
        modifierGroupId: 'group-1',
        menuItem: {
          menuCategory: { menu: { status: MenuStatus.PUBLISHED } },
        },
      },
    });
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(translationDeleteManyMock).not.toHaveBeenCalled();
  });

  it('looks up the published usage on the root group of a nested group', async () => {
    findUniqueMock.mockResolvedValue(
      optionIn({
        optionCount: 1,
        minSelect: 1,
        parentOption: {
          modifierGroup: { id: 'root-group', parentOption: null },
        },
      }),
    );
    linkCountMock.mockResolvedValue(1);

    await expect(service.execute(authUser, 'option-1')).rejects.toMatchObject({
      response: { code: 'MODIFIER_OPTION_REQUIRED' },
    });
    expect(linkCountMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ modifierGroupId: 'root-group' }),
      }),
    );
  });

  it('allows emptying a required group that no published item uses', async () => {
    findUniqueMock.mockResolvedValue(
      optionIn({ optionCount: 1, isRequired: true }),
    );

    await service.execute(authUser, 'option-1');

    expect(deleteManyMock).toHaveBeenCalled();
  });

  it('answers 400 for an unknown option', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'option-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
