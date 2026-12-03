import { ConflictException, NotFoundException } from '@nestjs/common';
import { MenuStatus, TranslationEntityType } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteMenuCategoryService } from './delete-menu-category.service';

describe('DeleteMenuCategoryService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const findUniqueMock = jest.fn();
  const translationDeleteManyMock = jest.fn();
  const categoryDeleteManyMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    menuCategory: {
      findUnique: findUniqueMock,
      deleteMany: categoryDeleteManyMock,
    },
    translation: { deleteMany: translationDeleteManyMock },
    menuItemMedia: { findMany: jest.fn().mockResolvedValue([]) },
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

  const categoryWith = (
    overrides: {
      status?: MenuStatus;
      children?: number;
      items?: { id: string; media: { url: string }[] }[];
    } = {},
  ) => ({
    id: 'category-1',
    menu: {
      branchId: 'branch-1',
      status: overrides.status ?? MenuStatus.DRAFT,
    },
    _count: { children: overrides.children ?? 0 },
    items: overrides.items ?? [],
  });

  let service: DeleteMenuCategoryService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeleteMenuCategoryService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue(undefined);
    translationDeleteManyMock.mockReturnValue('translations');
    categoryDeleteManyMock.mockReturnValue('category');
    transactionMock.mockResolvedValue([]);
    removeMock.mockResolvedValue({ error: null });
  });

  it('deletes an empty category with its translations', async () => {
    findUniqueMock.mockResolvedValue(categoryWith());

    await service.execute(authUser, 'category-1', {});

    expect(translationDeleteManyMock).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            entityType: TranslationEntityType.MENU_CATEGORY,
            entityId: 'category-1',
          },
          { entityType: TranslationEntityType.MENU_ITEM, entityId: { in: [] } },
        ],
      },
    });
    expect(categoryDeleteManyMock).toHaveBeenCalledWith({
      where: { id: 'category-1' },
    });
    expect(transactionMock).toHaveBeenCalledWith(['translations', 'category']);
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('answers 409 CATEGORY_HAS_ITEMS with the count when cascade is missing', async () => {
    findUniqueMock.mockResolvedValue(
      categoryWith({
        items: [
          { id: 'item-1', media: [] },
          { id: 'item-2', media: [] },
        ],
      }),
    );

    await expect(
      service.execute(authUser, 'category-1', {}),
    ).rejects.toMatchObject({
      response: { code: 'CATEGORY_HAS_ITEMS', itemCount: 2 },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('cascades to the items, their translations and stored images with cascade=true', async () => {
    findUniqueMock.mockResolvedValue(
      categoryWith({
        items: [
          {
            id: 'item-1',
            media: [
              {
                url: 'https://cdn.example.com/storage/v1/object/public/menu-media/menu-items/item-1/abc123.png',
              },
            ],
          },
          { id: 'item-2', media: [] },
        ],
      }),
    );

    await service.execute(authUser, 'category-1', { cascade: 'true' });

    expect(translationDeleteManyMock).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            entityType: TranslationEntityType.MENU_CATEGORY,
            entityId: 'category-1',
          },
          {
            entityType: TranslationEntityType.MENU_ITEM,
            entityId: { in: ['item-1', 'item-2'] },
          },
        ],
      },
    });
    expect(removeMock).toHaveBeenCalledWith(['menu-items/item-1/abc123.png']);
  });

  it('refuses a category with subcategories even with cascade=true', async () => {
    findUniqueMock.mockResolvedValue(categoryWith({ children: 2 }));

    await expect(
      service.execute(authUser, 'category-1', { cascade: 'true' }),
    ).rejects.toMatchObject({
      response: { code: 'CATEGORY_HAS_CHILDREN', childCount: 2 },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('refuses a non draft menu', async () => {
    findUniqueMock.mockResolvedValue(
      categoryWith({ status: MenuStatus.PUBLISHED }),
    );

    await expect(
      service.execute(authUser, 'category-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 400 for an unknown category', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'category-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
