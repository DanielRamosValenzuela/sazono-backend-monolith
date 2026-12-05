import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, type Prisma } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { ReorderMenuItemsService } from './reorder-menu-items.service';

describe('ReorderMenuItemsService', () => {
  const categoryFindUniqueMock = jest.fn();
  const executeRawMock = jest.fn();
  const prisma = {
    menuCategory: {
      findUnique: categoryFindUniqueMock,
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

  let service: ReorderMenuItemsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReorderMenuItemsService(prisma, branchAccessService);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    executeRawMock.mockResolvedValue(2);
  });

  it('reorders items with one statement scoped to the category', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }, { id: 'item-b' }],
    });

    const result = await service.execute(authUser, 'category-1', {
      orderedItemIds: ['item-b', 'item-a'],
    });

    expect(result).toEqual({ reorderedCount: 2 });
    expect(executeRawMock).toHaveBeenCalledTimes(1);
    const statement = executeRawMock.mock.calls[0][0] as Prisma.Sql;
    expect(statement.values).toEqual([['item-b', 'item-a'], 'category-1']);
    expect(statement.sql).toContain('menu_items');
    expect(statement.sql).toContain('WITH ORDINALITY');
  });

  it('rejects when the id list does not match the category items', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }, { id: 'item-b' }],
    });

    await expect(
      service.execute(authUser, 'category-1', {
        orderedItemIds: ['item-a'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects reordering on a published menu', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: {
        id: 'menu-1',
        branchId: 'branch-1',
        status: MenuStatus.PUBLISHED,
      },
      items: [{ id: 'item-a' }],
    });

    await expect(
      service.execute(authUser, 'category-1', {
        orderedItemIds: ['item-a'],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects a category id that does not exist', async () => {
    categoryFindUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing-category', {
        orderedItemIds: ['item-a'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a foreign id with the same list length and writes nothing', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }, { id: 'item-b' }],
    });

    const error = await service
      .execute(authUser, 'category-1', {
        orderedItemIds: ['item-a', 'item-from-another-category'],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'MENU_REORDER_MISMATCH',
    });
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('rejects a duplicated id and writes nothing', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }, { id: 'item-b' }],
    });

    await expect(
      service.execute(authUser, 'category-1', {
        orderedItemIds: ['item-a', 'item-a', 'item-b'],
      }),
    ).rejects.toMatchObject({ response: { code: 'MENU_REORDER_MISMATCH' } });
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('checks the branch access of the category before any write', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-9', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }],
    });
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(
      service.execute(authUser, 'category-1', { orderedItemIds: ['item-a'] }),
    ).rejects.toThrow('forbidden');
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-9',
      expect.anything(),
    );
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it('answers 409 with a stable code when the statement updated fewer rows than requested', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      items: [{ id: 'item-a' }, { id: 'item-b' }],
    });
    executeRawMock.mockResolvedValue(1);

    await expect(
      service.execute(authUser, 'category-1', {
        orderedItemIds: ['item-b', 'item-a'],
      }),
    ).rejects.toMatchObject({ response: { code: 'MENU_REORDER_STALE' } });
  });

  it('flags a published menu with MENU_NOT_DRAFT', async () => {
    categoryFindUniqueMock.mockResolvedValue({
      id: 'category-1',
      menu: {
        id: 'menu-1',
        branchId: 'branch-1',
        status: MenuStatus.PUBLISHED,
      },
      items: [{ id: 'item-a' }],
    });

    await expect(
      service.execute(authUser, 'category-1', { orderedItemIds: ['item-a'] }),
    ).rejects.toMatchObject({ response: { code: 'MENU_NOT_DRAFT' } });
  });
});
