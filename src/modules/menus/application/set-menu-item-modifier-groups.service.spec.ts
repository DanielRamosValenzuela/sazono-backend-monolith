import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { SetMenuItemModifierGroupsService } from './set-menu-item-modifier-groups.service';

describe('SetMenuItemModifierGroupsService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const groupFindManyMock = jest.fn();
  const transactionMock = jest.fn();
  const queryRawMock = jest.fn();
  const deleteManyMock = jest.fn();
  const createManyMock = jest.fn();
  const callOrder: string[] = [];
  const itemFindUniqueMock = jest.fn();
  const prisma = {
    menuItem: { findUnique: itemFindUniqueMock },
    modifierGroup: { findMany: groupFindManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const service = new SetMenuItemModifierGroupsService(prisma, {
    ensureAccess: jest.fn().mockResolvedValue(undefined),
  } as unknown as BranchAccessService);

  const itemOnMenu = (status: MenuStatus) => ({
    menuCategory: { menu: { branchId: 'branch-1', status } },
  });

  const record = (id: string, parentOptionId: string | null) => ({
    id,
    branchId: 'branch-1',
    parentOptionId,
    name: id,
    selectionType: 'ONE',
    minSelect: 0,
    maxSelect: null,
    isRequired: false,
    sortOrder: 0,
    options: [],
  });

  beforeEach(() => {
    jest.clearAllMocks();
    callOrder.length = 0;
    queryRawMock.mockImplementation(() => {
      callOrder.push('lock');
      return Promise.resolve([{ id: 'item-1' }]);
    });
    deleteManyMock.mockImplementation(() => {
      callOrder.push('deleteMany');
      return Promise.resolve({ count: 1 });
    });
    createManyMock.mockImplementation(() => {
      callOrder.push('createMany');
      return Promise.resolve({ count: 1 });
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: queryRawMock,
          menuItemModifierGroup: {
            deleteMany: deleteManyMock,
            createMany: createManyMock,
          },
        }),
    );
    itemFindUniqueMock.mockResolvedValue(itemOnMenu(MenuStatus.DRAFT));
  });

  it('rejects child groups: they are attached from their parent option', async () => {
    groupFindManyMock.mockResolvedValue([record('child', 'option-1')]);

    await expect(
      service.execute(authUser, 'item-1', { modifierGroupIds: ['child'] }),
    ).rejects.toThrow(BadRequestException);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it.each([MenuStatus.PUBLISHED, MenuStatus.ARCHIVED])(
    'rejects changes on a %s menu with 409 and writes nothing',
    async (status) => {
      itemFindUniqueMock.mockResolvedValue(itemOnMenu(status));

      await expect(
        service.execute(authUser, 'item-1', { modifierGroupIds: ['root'] }),
      ).rejects.toThrow(ConflictException);
      expect(groupFindManyMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    },
  );

  it('links root groups', async () => {
    groupFindManyMock.mockResolvedValue([record('root', null)]);

    const result = await service.execute(authUser, 'item-1', {
      modifierGroupIds: ['root'],
    });

    expect(result).toHaveLength(1);
    expect(transactionMock).toHaveBeenCalledTimes(1);
  });

  it('locks the item before replacing the set and keeps the requested order', async () => {
    groupFindManyMock.mockResolvedValue([
      record('first', null),
      record('second', null),
    ]);

    await service.execute(authUser, 'item-1', {
      modifierGroupIds: ['second', 'first', 'second'],
    });

    expect(callOrder).toEqual(['lock', 'deleteMany', 'createMany']);
    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { menuItemId: 'item-1' },
    });
    expect(createManyMock).toHaveBeenCalledWith({
      data: [
        { menuItemId: 'item-1', modifierGroupId: 'second', sortOrder: 0 },
        { menuItemId: 'item-1', modifierGroupId: 'first', sortOrder: 1 },
      ],
    });
  });

  it('answers 404 without replacing anything when the item vanished before the lock', async () => {
    groupFindManyMock.mockResolvedValue([record('root', null)]);
    queryRawMock.mockResolvedValue([]);

    await expect(
      service.execute(authUser, 'item-1', { modifierGroupIds: ['root'] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deleteManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
  });
});
