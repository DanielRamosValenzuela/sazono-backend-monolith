import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  MenuStatus,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { DietaryTag } from '../domain/dietary-tags';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { UpdateMenuItemService } from './update-menu-item.service';

describe('UpdateMenuItemService', () => {
  const itemFindUniqueMock = jest.fn();
  const stationFindUniqueMock = jest.fn();
  const itemUpdateMock = jest.fn();
  const itemAggregateMock = jest.fn();
  const categoryFindUniqueMock = jest.fn();
  const prisma = {
    menuItem: {
      findUnique: itemFindUniqueMock,
      update: itemUpdateMock,
      aggregate: itemAggregateMock,
    },
    menuCategory: {
      findUnique: categoryFindUniqueMock,
    },
    preparationStation: {
      findUnique: stationFindUniqueMock,
    },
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

  let service: UpdateMenuItemService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UpdateMenuItemService(prisma, branchAccessService);
  });

  it('updates price and availability without touching the station', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    itemUpdateMock.mockResolvedValue({
      id: 'item-1',
      menuCategoryId: 'category-1',
      name: 'Pisco Sour',
      description: null,
      price: { toString: () => '6900' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: false,
      sortOrder: 0,
      media: [],
      preparationStation: {
        id: 'station-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
      modifierGroups: [],
    });

    const result = await service.execute(authUser, 'item-1', {
      price: '6900',
      isAvailable: false,
    });

    expect(result.price).toBe('6900');
    expect(result.isAvailable).toBe(false);
    expect(stationFindUniqueMock).not.toHaveBeenCalled();
    const updateArgs = itemUpdateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data).toEqual({ price: '6900', isAvailable: false });
  });

  it.each<[string, DietaryTag[]]>([
    ['sets the tags', ['GLUTEN', 'SPICY']],
    ['clears the tags with an empty array', []],
  ])('%s and returns them', async (_label, dietaryTags) => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    itemUpdateMock.mockResolvedValue({
      id: 'item-1',
      menuCategoryId: 'category-1',
      name: 'Pisco Sour',
      description: null,
      price: { toString: () => '6900' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: true,
      dietaryTags,
      sortOrder: 0,
      media: [],
      preparationStation: {
        id: 'station-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
      modifierGroups: [],
    });

    const result = await service.execute(authUser, 'item-1', { dietaryTags });

    const updateArgs = itemUpdateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data).toEqual({ dietaryTags });
    expect(result.dietaryTags).toEqual(dietaryTags);
  });

  it.each([
    ['an empty string', ''],
    ['whitespace', '   '],
    ['null', null],
  ])('clears description and sku when given %s', async (_label, value) => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
    });
    ensureAccessMock.mockResolvedValue({});
    itemUpdateMock.mockResolvedValue({
      id: 'item-1',
      menuCategoryId: 'category-1',
      name: 'Pisco Sour',
      description: null,
      price: { toString: () => '6900' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: true,
      sortOrder: 0,
      media: [],
      preparationStation: {
        id: 'station-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
      modifierGroups: [],
    });

    await service.execute(authUser, 'item-1', {
      description: value,
      sku: value,
    });

    const updateArgs = itemUpdateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data).toEqual({ description: null, sku: null });
  });

  it('validates a new preparation station belongs to the same branch and is active', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    stationFindUniqueMock.mockResolvedValue({
      id: 'station-2',
      branchId: 'branch-2',
      status: PreparationStationStatus.ACTIVE,
    });

    await expect(
      service.execute(authUser, 'item-1', {
        preparationStationId: 'station-2',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  describe('moving to another category', () => {
    const updatedItem = {
      id: 'item-1',
      menuCategoryId: 'category-2',
      name: 'Pisco Sour',
      description: null,
      price: { toString: () => '6900' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: true,
      sortOrder: 5,
      media: [],
      preparationStation: {
        id: 'station-1',
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.ACTIVE,
      },
      modifierGroups: [],
    };

    beforeEach(() => {
      itemFindUniqueMock.mockResolvedValue({
        id: 'item-1',
        menuCategoryId: 'category-1',
        menuCategory: {
          id: 'category-1',
          menuId: 'menu-1',
          menu: {
            id: 'menu-1',
            branchId: 'branch-1',
            status: MenuStatus.DRAFT,
          },
        },
      });
      ensureAccessMock.mockResolvedValue({});
      categoryFindUniqueMock.mockResolvedValue({ menuId: 'menu-1' });
      itemAggregateMock.mockResolvedValue({ _max: { sortOrder: 4 } });
      itemUpdateMock.mockResolvedValue(updatedItem);
    });

    it('moves the item to the end of a category of the same menu', async () => {
      const result = await service.execute(authUser, 'item-1', {
        menuCategoryId: 'category-2',
      });

      expect(result.menuCategoryId).toBe('category-2');
      expect(categoryFindUniqueMock).toHaveBeenCalledWith({
        where: { id: 'category-2' },
        select: { menuId: true },
      });
      expect(itemAggregateMock).toHaveBeenCalledWith({
        where: { menuCategoryId: 'category-2' },
        _max: { sortOrder: true },
      });
      const updateArgs = itemUpdateMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data).toEqual({
        menuCategoryId: 'category-2',
        sortOrder: 5,
      });
    });

    it('starts at 0 when the destination category is empty', async () => {
      itemAggregateMock.mockResolvedValue({ _max: { sortOrder: null } });

      await service.execute(authUser, 'item-1', {
        menuCategoryId: 'category-2',
      });

      const updateArgs = itemUpdateMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data.sortOrder).toBe(0);
    });

    it('respects an explicit sortOrder without computing the end position', async () => {
      await service.execute(authUser, 'item-1', {
        menuCategoryId: 'category-2',
        sortOrder: 1,
      });

      expect(itemAggregateMock).not.toHaveBeenCalled();
      const updateArgs = itemUpdateMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data).toEqual({
        menuCategoryId: 'category-2',
        sortOrder: 1,
      });
    });

    it('does nothing special when the category is the current one', async () => {
      await service.execute(authUser, 'item-1', {
        menuCategoryId: 'category-1',
        name: 'Nuevo',
      });

      expect(categoryFindUniqueMock).not.toHaveBeenCalled();
      const updateArgs = itemUpdateMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data).toEqual({ name: 'Nuevo' });
    });

    it.each([
      ['belongs to another menu', { menuId: 'menu-9' }],
      ['does not exist', null],
    ])('rejects a destination category that %s', async (_label, target) => {
      categoryFindUniqueMock.mockResolvedValue(target);

      await expect(
        service.execute(authUser, 'item-1', { menuCategoryId: 'category-2' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(itemUpdateMock).not.toHaveBeenCalled();
    });
  });

  it('rejects edits on a published menu', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: {
          id: 'menu-1',
          branchId: 'branch-1',
          status: MenuStatus.PUBLISHED,
        },
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });

    await expect(
      service.execute(authUser, 'item-1', { name: 'Nuevo nombre' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  describe('preparation station changes', () => {
    const itemOnStation = (preparationStationId: string) => ({
      id: 'item-1',
      preparationStationId,
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
    });
    const updatedOnStation = (stationId: string) => ({
      id: 'item-1',
      menuCategoryId: 'category-1',
      name: 'Pisco Sour',
      description: null,
      price: { toString: () => '6900' },
      sku: null,
      itemType: 'DRINK',
      isAvailable: true,
      sortOrder: 0,
      media: [],
      preparationStation: {
        id: stationId,
        name: 'Barra',
        stationType: PreparationStationType.BAR,
        status: PreparationStationStatus.INACTIVE,
      },
      modifierGroups: [],
    });

    beforeEach(() => {
      ensureAccessMock.mockResolvedValue({
        staffUserId: 'staff-1',
        branchId: 'branch-1',
        restaurantId: 'restaurant-1',
      });
    });

    it('saves an item whose unchanged station is inactive without looking the station up', async () => {
      itemFindUniqueMock.mockResolvedValue(itemOnStation('station-1'));
      itemUpdateMock.mockResolvedValue(updatedOnStation('station-1'));

      const result = await service.execute(authUser, 'item-1', {
        price: '6900',
        preparationStationId: 'station-1',
      });

      expect(result.price).toBe('6900');
      expect(stationFindUniqueMock).not.toHaveBeenCalled();
      expect(itemUpdateMock).toHaveBeenCalledTimes(1);
    });

    it('rejects moving the item to a different inactive station', async () => {
      itemFindUniqueMock.mockResolvedValue(itemOnStation('station-1'));
      stationFindUniqueMock.mockResolvedValue({
        id: 'station-2',
        branchId: 'branch-1',
        status: PreparationStationStatus.INACTIVE,
      });

      await expect(
        service.execute(authUser, 'item-1', {
          preparationStationId: 'station-2',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(itemUpdateMock).not.toHaveBeenCalled();
    });

    it('moves the item to a different active station', async () => {
      itemFindUniqueMock.mockResolvedValue(itemOnStation('station-1'));
      stationFindUniqueMock.mockResolvedValue({
        id: 'station-2',
        branchId: 'branch-1',
        status: PreparationStationStatus.ACTIVE,
      });
      itemUpdateMock.mockResolvedValue(updatedOnStation('station-2'));

      await service.execute(authUser, 'item-1', {
        preparationStationId: 'station-2',
      });

      const updateArgs = itemUpdateMock.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArgs.data).toEqual({ preparationStationId: 'station-2' });
    });
  });
});
