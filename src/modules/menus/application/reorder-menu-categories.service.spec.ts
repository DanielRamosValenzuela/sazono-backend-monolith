import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, type Prisma } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { ReorderMenuCategoriesService } from './reorder-menu-categories.service';

describe('ReorderMenuCategoriesService', () => {
  const menuFindUniqueMock = jest.fn();
  const executeRawMock = jest.fn();
  const prisma = {
    menu: {
      findUnique: menuFindUniqueMock,
    },
    $executeRaw: executeRawMock,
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

  let service: ReorderMenuCategoriesService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReorderMenuCategoriesService(prisma, branchAccessService);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    executeRawMock.mockResolvedValue(3);
  });

  it('reorders categories with one statement scoped to the menu', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }, { id: 'cat-b' }, { id: 'cat-c' }],
    });

    const result = await service.execute(authUser, 'menu-1', {
      orderedCategoryIds: ['cat-c', 'cat-a', 'cat-b'],
    });

    expect(result).toEqual({ reorderedCount: 3 });
    expect(executeRawMock).toHaveBeenCalledTimes(1);
    const statement = executeRawMock.mock.calls[0][0] as Prisma.Sql;
    expect(statement.values).toEqual([['cat-c', 'cat-a', 'cat-b'], 'menu-1']);
    expect(statement.sql).toContain('menu_categories');
    expect(statement.sql).toContain('WITH ORDINALITY');
  });

  it('rejects when the id list does not match the menu categories', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }, { id: 'cat-b' }],
    });

    await expect(
      service.execute(authUser, 'menu-1', {
        orderedCategoryIds: ['cat-a', 'cat-missing'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects reordering on a published menu', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.PUBLISHED,
      categories: [{ id: 'cat-a' }],
    });

    await expect(
      service.execute(authUser, 'menu-1', {
        orderedCategoryIds: ['cat-a'],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects a menu id that does not exist', async () => {
    menuFindUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing-menu', {
        orderedCategoryIds: ['cat-a'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
