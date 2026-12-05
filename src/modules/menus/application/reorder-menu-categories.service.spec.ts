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

  it('rejects a foreign id with the same list length and writes nothing', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }, { id: 'cat-b' }],
    });

    await expect(
      service.execute(authUser, 'menu-1', {
        orderedCategoryIds: ['cat-a', 'cat-from-another-menu'],
      }),
    ).rejects.toMatchObject({ response: { code: 'MENU_REORDER_MISMATCH' } });
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects a duplicated id and writes nothing', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }, { id: 'cat-b' }],
    });

    await expect(
      service.execute(authUser, 'menu-1', {
        orderedCategoryIds: ['cat-a', 'cat-a', 'cat-b'],
      }),
    ).rejects.toMatchObject({ response: { code: 'MENU_REORDER_MISMATCH' } });
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('checks the branch access of the menu before any write', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-9',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }],
    });
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(
      service.execute(authUser, 'menu-1', { orderedCategoryIds: ['cat-a'] }),
    ).rejects.toThrow('forbidden');
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-9',
      expect.anything(),
    );
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('answers 409 with a stable code when the statement updated fewer rows than requested', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.DRAFT,
      categories: [{ id: 'cat-a' }, { id: 'cat-b' }],
    });
    executeRawMock.mockResolvedValue(1);

    await expect(
      service.execute(authUser, 'menu-1', {
        orderedCategoryIds: ['cat-b', 'cat-a'],
      }),
    ).rejects.toMatchObject({ response: { code: 'MENU_REORDER_STALE' } });
  });

  it('flags a published menu with MENU_NOT_DRAFT', async () => {
    menuFindUniqueMock.mockResolvedValue({
      id: 'menu-1',
      branchId: 'branch-1',
      status: MenuStatus.PUBLISHED,
      categories: [{ id: 'cat-a' }],
    });

    await expect(
      service.execute(authUser, 'menu-1', { orderedCategoryIds: ['cat-a'] }),
    ).rejects.toMatchObject({ response: { code: 'MENU_NOT_DRAFT' } });
  });
});
