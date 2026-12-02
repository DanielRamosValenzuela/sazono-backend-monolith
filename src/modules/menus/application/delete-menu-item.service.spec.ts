import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { MenuStatus, TranslationEntityType } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteMenuItemService } from './delete-menu-item.service';

describe('DeleteMenuItemService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const findUniqueMock = jest.fn();
  const translationDeleteManyMock = jest.fn();
  const itemDeleteManyMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    menuItem: { findUnique: findUniqueMock, deleteMany: itemDeleteManyMock },
    translation: { deleteMany: translationDeleteManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const removeMock = jest.fn();
  const fromMock = jest.fn(() => ({ remove: removeMock }));
  const supabaseService = {
    adminClient: { storage: { from: fromMock } },
  } as unknown as SupabaseService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const itemIn = (status: MenuStatus, media: { id: string }[] = []) => ({
    id: 'item-1',
    media,
    menuCategory: { menu: { branchId: 'branch-1', status } },
  });

  let service: DeleteMenuItemService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeleteMenuItemService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue(undefined);
    translationDeleteManyMock.mockReturnValue('translations');
    itemDeleteManyMock.mockReturnValue('item');
    transactionMock.mockResolvedValue([]);
    removeMock.mockResolvedValue({ error: null });
  });

  it('deletes the translations and the item in one transaction and removes the stored image', async () => {
    findUniqueMock.mockResolvedValue(
      itemIn(MenuStatus.DRAFT, [{ id: 'media-1' }]),
    );

    await service.execute(authUser, 'item-1');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      'ADMIN',
    ]);
    expect(translationDeleteManyMock).toHaveBeenCalledWith({
      where: {
        entityType: TranslationEntityType.MENU_ITEM,
        entityId: 'item-1',
      },
    });
    expect(itemDeleteManyMock).toHaveBeenCalledWith({
      where: { id: 'item-1' },
    });
    expect(transactionMock).toHaveBeenCalledWith(['translations', 'item']);
    expect(fromMock).toHaveBeenCalledWith('menu-media');
    expect(removeMock).toHaveBeenCalledWith(['menu-items/item-1/primary']);
  });

  it('does not touch storage when the item has no image', async () => {
    findUniqueMock.mockResolvedValue(itemIn(MenuStatus.DRAFT));

    await service.execute(authUser, 'item-1');

    expect(removeMock).not.toHaveBeenCalled();
  });

  it('succeeds even when the storage removal fails', async () => {
    findUniqueMock.mockResolvedValue(
      itemIn(MenuStatus.DRAFT, [{ id: 'media-1' }]),
    );
    removeMock.mockRejectedValue(new Error('storage down'));
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await expect(service.execute(authUser, 'item-1')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    expect(transactionMock).toHaveBeenCalled();
  });

  it.each([MenuStatus.PUBLISHED, MenuStatus.ARCHIVED])(
    'refuses items of a %s menu',
    async (status) => {
      findUniqueMock.mockResolvedValue(itemIn(status));

      await expect(service.execute(authUser, 'item-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(transactionMock).not.toHaveBeenCalled();
    },
  );

  it('answers 400 for an unknown item', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'item-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('propagates the branch access refusal', async () => {
    findUniqueMock.mockResolvedValue(itemIn(MenuStatus.DRAFT));
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(service.execute(authUser, 'item-1')).rejects.toThrow(
      'forbidden',
    );
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
