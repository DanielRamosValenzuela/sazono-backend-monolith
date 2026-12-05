import { BadRequestException, ConflictException } from '@nestjs/common';
import { MenuStatus } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { DeleteMenuCategoryTranslationService } from './delete-menu-category-translation.service';
import { DeleteMenuItemTranslationService } from './delete-menu-item-translation.service';

describe('menu translation delete services', () => {
  const itemFindUniqueMock = jest.fn();
  const categoryFindUniqueMock = jest.fn();
  const deleteManyMock = jest.fn();
  const ensureAccessMock = jest.fn();

  const prisma = {
    menuItem: { findUnique: itemFindUniqueMock },
    menuCategory: { findUnique: categoryFindUniqueMock },
    translation: { deleteMany: deleteManyMock },
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const draftMenu = {
    id: 'menu-1',
    branchId: 'branch-1',
    status: MenuStatus.DRAFT,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue({});
    deleteManyMock.mockResolvedValue({ count: 2 });
  });

  describe('DeleteMenuItemTranslationService', () => {
    const service = new DeleteMenuItemTranslationService(
      prisma,
      branchAccessService,
    );

    it('deletes every translation row of the item for the locale', async () => {
      itemFindUniqueMock.mockResolvedValue({
        id: 'item-1',
        menuCategory: { menu: draftMenu },
      });

      await service.execute(authUser, 'item-1', 'en');

      expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
        'ADMIN',
      ]);
      expect(deleteManyMock).toHaveBeenCalledWith({
        where: { entityType: 'MENU_ITEM', entityId: 'item-1', locale: 'en' },
      });
    });

    it('rejects an unsupported locale', async () => {
      await expect(
        service.execute(authUser, 'item-1', 'zz'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(itemFindUniqueMock).not.toHaveBeenCalled();
    });

    it('rejects an unknown item', async () => {
      itemFindUniqueMock.mockResolvedValue(null);

      await expect(
        service.execute(authUser, 'item-1', 'en'),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'MENU_ITEM_NOT_FOUND' },
      });
      expect(deleteManyMock).not.toHaveBeenCalled();
    });

    it('rejects a menu that is not a draft', async () => {
      itemFindUniqueMock.mockResolvedValue({
        id: 'item-1',
        menuCategory: { menu: { ...draftMenu, status: MenuStatus.PUBLISHED } },
      });

      await expect(
        service.execute(authUser, 'item-1', 'en'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(deleteManyMock).not.toHaveBeenCalled();
    });

    it('does not delete when branch access is refused', async () => {
      itemFindUniqueMock.mockResolvedValue({
        id: 'item-1',
        menuCategory: { menu: draftMenu },
      });
      ensureAccessMock.mockRejectedValue(new Error('forbidden'));

      await expect(service.execute(authUser, 'item-1', 'en')).rejects.toThrow(
        'forbidden',
      );
      expect(deleteManyMock).not.toHaveBeenCalled();
    });
  });

  describe('DeleteMenuCategoryTranslationService', () => {
    const service = new DeleteMenuCategoryTranslationService(
      prisma,
      branchAccessService,
    );

    it('deletes every translation row of the category for the locale', async () => {
      categoryFindUniqueMock.mockResolvedValue({
        id: 'category-1',
        menu: draftMenu,
      });

      await service.execute(authUser, 'category-1', 'en');

      expect(deleteManyMock).toHaveBeenCalledWith({
        where: {
          entityType: 'MENU_CATEGORY',
          entityId: 'category-1',
          locale: 'en',
        },
      });
    });

    it('rejects an unsupported locale', async () => {
      await expect(
        service.execute(authUser, 'category-1', 'zz'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(categoryFindUniqueMock).not.toHaveBeenCalled();
    });

    it('rejects an unknown category', async () => {
      categoryFindUniqueMock.mockResolvedValue(null);

      await expect(
        service.execute(authUser, 'category-1', 'en'),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'MENU_CATEGORY_NOT_FOUND' },
      });
    });

    it('rejects a menu that is not a draft', async () => {
      categoryFindUniqueMock.mockResolvedValue({
        id: 'category-1',
        menu: { ...draftMenu, status: MenuStatus.ARCHIVED },
      });

      await expect(
        service.execute(authUser, 'category-1', 'en'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(deleteManyMock).not.toHaveBeenCalled();
    });
  });
});
