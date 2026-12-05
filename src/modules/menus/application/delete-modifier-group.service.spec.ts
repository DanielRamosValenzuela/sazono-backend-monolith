import { NotFoundException } from '@nestjs/common';
import { MenuStatus } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import {
  collectOptionImageUrls,
  DeleteModifierGroupService,
} from './delete-modifier-group.service';

describe('DeleteModifierGroupService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const findUniqueMock = jest.fn();
  const deleteManyMock = jest.fn();
  const translationDeleteManyMock = jest.fn();
  const transactionMock = jest.fn((operations: Promise<unknown>[]) =>
    Promise.all(operations),
  );
  const prisma = {
    modifierGroup: { findUnique: findUniqueMock, deleteMany: deleteManyMock },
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

  const link = (name: string, status: MenuStatus) => ({
    menuItem: { name, menuCategory: { menu: { status } } },
  });

  const groupWith = (menuItems: ReturnType<typeof link>[] = []) => ({
    id: 'group-1',
    branchId: 'branch-1',
    menuItems,
    options: [
      {
        id: 'option-1',
        imageUrl:
          'https://cdn.example.com/storage/v1/object/public/menu-media/modifier-options/option-1/abc.png',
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
      },
      { id: 'option-2', imageUrl: null, childGroups: [] },
    ],
  });

  let service: DeleteModifierGroupService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeleteModifierGroupService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue(undefined);
    deleteManyMock.mockResolvedValue({ count: 1 });
    translationDeleteManyMock.mockResolvedValue({ count: 0 });
    removeMock.mockResolvedValue({ error: null });
  });

  it('deletes an unused group and removes the images of the whole option tree', async () => {
    findUniqueMock.mockResolvedValue(groupWith());

    await service.execute(authUser, 'group-1', {});

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      'ADMIN',
    ]);
    expect(deleteManyMock).toHaveBeenCalledWith({ where: { id: 'group-1' } });
    expect(removeMock).toHaveBeenCalledWith([
      'modifier-options/option-1/abc.png',
      'modifier-options/child-option/def.png',
    ]);
  });

  it('deletes the translations of the whole subtree in the same transaction as the group', async () => {
    findUniqueMock.mockResolvedValue(groupWith());

    await service.execute(authUser, 'group-1', {});

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(translationDeleteManyMock).toHaveBeenCalledTimes(1);

    const where = (
      translationDeleteManyMock.mock.calls[0] as [
        { where: { entityId: { in: string[] } } },
      ]
    )[0].where;

    expect([...where.entityId.in].sort()).toEqual(
      ['group-1', 'option-1', 'option-2', 'child-group', 'child-option'].sort(),
    );
    expect(translationDeleteManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      deleteManyMock.mock.invocationCallOrder[0],
    );
  });

  it('answers 409 MODIFIER_GROUP_IN_USE with count and the first names when items use it', async () => {
    findUniqueMock.mockResolvedValue(
      groupWith(
        ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) =>
          link(name, MenuStatus.DRAFT),
        ),
      ),
    );

    await expect(
      service.execute(authUser, 'group-1', {}),
    ).rejects.toMatchObject({
      response: {
        code: 'MODIFIER_GROUP_IN_USE',
        count: 7,
        items: ['A', 'B', 'C', 'D', 'E'],
        inPublishedMenu: false,
      },
    });
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(translationDeleteManyMock).not.toHaveBeenCalled();
  });

  it('deletes a group used only by draft and archived menus when detach=true', async () => {
    findUniqueMock.mockResolvedValue(
      groupWith([link('A', MenuStatus.DRAFT), link('B', MenuStatus.ARCHIVED)]),
    );

    await service.execute(authUser, 'group-1', { detach: 'true' });

    expect(deleteManyMock).toHaveBeenCalledWith({ where: { id: 'group-1' } });
  });

  it('refuses a group used by the published menu even with detach=true', async () => {
    findUniqueMock.mockResolvedValue(
      groupWith([link('A', MenuStatus.PUBLISHED), link('B', MenuStatus.DRAFT)]),
    );

    await expect(
      service.execute(authUser, 'group-1', { detach: 'true' }),
    ).rejects.toMatchObject({
      response: {
        code: 'MODIFIER_GROUP_IN_USE',
        inPublishedMenu: true,
        count: 2,
      },
    });
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it('answers 400 for an unknown group', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'group-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('propagates the branch access refusal before deleting', async () => {
    findUniqueMock.mockResolvedValue(groupWith());
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(service.execute(authUser, 'group-1', {})).rejects.toThrow(
      'forbidden',
    );
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it('collectOptionImageUrls ignores options without an image', () => {
    expect(
      collectOptionImageUrls([
        { options: [{ id: 'a', imageUrl: null, childGroups: [] }] },
      ]),
    ).toEqual([]);
  });
});
