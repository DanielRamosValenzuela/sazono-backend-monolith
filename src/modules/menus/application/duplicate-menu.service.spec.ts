import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  Prisma,
  TranslationEntityType,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DuplicateMenuService } from './duplicate-menu.service';
import type { GetMenuDetailService } from './get-menu-detail.service';

type CreateManyArgs = { data: Array<Record<string, unknown>> };

describe('DuplicateMenuService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const findUniqueMock = jest.fn();
  const translationFindManyMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    menu: { findUnique: findUniqueMock },
    translation: { findMany: translationFindManyMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const executeDetailMock = jest.fn();
  const getMenuDetailService = {
    execute: executeDetailMock,
  } as unknown as GetMenuDetailService;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const executeRawMock = jest.fn();
  const menuFindFirstMock = jest.fn();
  const menuCreateMock = jest.fn();
  const categoryCreateManyMock = jest.fn();
  const itemCreateManyMock = jest.fn();
  const mediaCreateManyMock = jest.fn();
  const modifierCreateManyMock = jest.fn();
  const translationCreateManyMock = jest.fn();

  const sourceMenu = (status: MenuStatus) => ({
    id: 'menu-1',
    branchId: 'branch-1',
    name: 'Carta verano',
    status,
    version: 4,
    defaultLanguage: 'es',
    publishedAt: null,
    categories: [
      {
        id: 'cat-root',
        menuId: 'menu-1',
        name: 'Bebidas',
        sortOrder: 0,
        status: MenuCategoryStatus.ACTIVE,
        parentId: null,
        availability: null,
        items: [],
      },
      {
        id: 'cat-child',
        menuId: 'menu-1',
        name: 'Cocteles',
        sortOrder: 1,
        status: MenuCategoryStatus.HIDDEN,
        parentId: 'cat-root',
        availability: { days: [1, 2], from: '07:00', until: '12:00' },
        items: [
          {
            id: 'item-1',
            name: 'Pisco Sour',
            description: 'Clasico',
            price: '5900',
            sku: 'PS-1',
            itemType: 'DRINK',
            preparationStationId: 'station-1',
            isAvailable: false,
            dietaryTags: ['EGG', 'VEGETARIAN'],
            sortOrder: 2,
            media: [
              {
                mediaType: 'image',
                url: 'https://cdn/menu-media/menu-items/item-1/primary',
                sortOrder: 0,
              },
            ],
            modifierGroups: [{ modifierGroupId: 'group-1', sortOrder: 3 }],
          },
        ],
      },
    ],
  });

  let service: DuplicateMenuService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DuplicateMenuService(
      prisma,
      branchAccessService,
      getMenuDetailService,
      auditService,
    );
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: ['ADMIN'],
    });
    auditRecordMock.mockResolvedValue(undefined);
    translationFindManyMock.mockResolvedValue([
      {
        entityType: TranslationEntityType.MENU_CATEGORY,
        entityId: 'cat-child',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Cocktails',
      },
      {
        entityType: TranslationEntityType.MENU_ITEM,
        entityId: 'item-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Pisco Sour EN',
      },
    ]);
    menuFindFirstMock.mockResolvedValue({ version: 7 });
    menuCreateMock.mockResolvedValue({ id: 'menu-new' });
    executeRawMock.mockResolvedValue(1);
    executeDetailMock.mockResolvedValue({ menuId: 'menu-new' });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: executeRawMock,
          menu: { findFirst: menuFindFirstMock, create: menuCreateMock },
          menuCategory: { createMany: categoryCreateManyMock },
          menuItem: { createMany: itemCreateManyMock },
          menuItemMedia: { createMany: mediaCreateManyMock },
          menuItemModifierGroup: { createMany: modifierCreateManyMock },
          translation: { createMany: translationCreateManyMock },
        }),
    );
  });

  it('only re-links root modifier groups, so nested sub-groups travel with their parent option', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));

    await service.execute(authUser, 'menu-1', {});

    const linked = (
      modifierCreateManyMock.mock.calls[0] as [CreateManyArgs]
    )[0].data.map((link) => link.modifierGroupId);
    expect(linked).toEqual(['group-1']);
    expect(transactionMock).toHaveBeenCalledTimes(1);
  });

  it('shares the modifier groups, so their translations are not read or cloned', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));

    await service.execute(authUser, 'menu-1', {});

    const clauses = (
      translationFindManyMock.mock.calls[0] as [
        { where: { OR: Array<{ entityType: string }> } },
      ]
    )[0].where.OR;

    expect(clauses.map((clause) => clause.entityType)).toEqual([
      TranslationEntityType.MENU_CATEGORY,
      TranslationEntityType.MENU_ITEM,
    ]);
    expect(
      (translationCreateManyMock.mock.calls[0] as [CreateManyArgs])[0].data.map(
        (row) => row.entityType,
      ),
    ).toEqual([
      TranslationEntityType.MENU_CATEGORY,
      TranslationEntityType.MENU_ITEM,
    ]);
  });

  it('copies the whole tree into a new draft with remapped ids in one transaction', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.PUBLISHED));

    const result = await service.execute(authUser, 'menu-1', {});

    expect(result).toEqual({ menuId: 'menu-new' });
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      'ADMIN',
    ]);
    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(menuCreateMock).toHaveBeenCalledWith({
      data: {
        branchId: 'branch-1',
        name: 'Carta verano (copia)',
        defaultLanguage: 'es',
        status: MenuStatus.DRAFT,
        version: 8,
      },
    });

    const categories = (
      categoryCreateManyMock.mock.calls[0] as [CreateManyArgs]
    )[0].data;
    expect(categories).toHaveLength(2);
    const [root, child] = categories;
    expect(root.id).not.toBe('cat-root');
    expect(child.id).not.toBe('cat-child');
    expect(root.parentId).toBeNull();
    expect(child.parentId).toBe(root.id);
    expect(child).toMatchObject({
      menuId: 'menu-new',
      name: 'Cocteles',
      sortOrder: 1,
      status: MenuCategoryStatus.HIDDEN,
      availability: { days: [1, 2], from: '07:00', until: '12:00' },
    });
    expect(root).not.toHaveProperty('availability');

    const items = (itemCreateManyMock.mock.calls[0] as [CreateManyArgs])[0]
      .data;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      menuCategoryId: child.id,
      name: 'Pisco Sour',
      description: 'Clasico',
      price: '5900',
      sku: 'PS-1',
      itemType: 'DRINK',
      preparationStationId: 'station-1',
      isAvailable: false,
      dietaryTags: ['EGG', 'VEGETARIAN'],
      sortOrder: 2,
    });
    expect(items[0].id).not.toBe('item-1');

    expect(mediaCreateManyMock).toHaveBeenCalledWith({
      data: [
        {
          menuItemId: items[0].id,
          mediaType: 'image',
          url: 'https://cdn/menu-media/menu-items/item-1/primary',
          sortOrder: 0,
        },
      ],
    });
    expect(modifierCreateManyMock).toHaveBeenCalledWith({
      data: [
        { menuItemId: items[0].id, modifierGroupId: 'group-1', sortOrder: 3 },
      ],
    });

    const copiedTranslations = (
      translationCreateManyMock.mock.calls[0] as [CreateManyArgs]
    )[0].data;
    expect(copiedTranslations).toEqual([
      {
        entityType: TranslationEntityType.MENU_CATEGORY,
        entityId: child.id,
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Cocktails',
      },
      {
        entityType: TranslationEntityType.MENU_ITEM,
        entityId: items[0].id,
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Pisco Sour EN',
      },
    ]);
    expect(translationCreateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(executeDetailMock).toHaveBeenCalledWith(authUser, 'menu-new');
  });

  it('audits the duplicate in the same transaction with the source and the copy', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.PUBLISHED));

    await service.execute(authUser, 'menu-1', { name: 'Carta nueva' });

    expect(auditRecordMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(expect.anything(), {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'ADMIN',
      action: 'MENU_DUPLICATED',
      entityType: 'Menu',
      entityId: 'menu-new',
      before: {
        sourceMenuId: 'menu-1',
        sourceName: 'Carta verano',
        sourceStatus: MenuStatus.PUBLISHED,
      },
      after: {
        status: MenuStatus.DRAFT,
        name: 'Carta nueva',
        version: 8,
        categories: 2,
        items: 1,
      },
    });
  });

  it('does not audit when the copy fails', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));
    itemCreateManyMock.mockRejectedValueOnce(new Error('db down'));

    await expect(service.execute(authUser, 'menu-1', {})).rejects.toThrow(
      'db down',
    );
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('takes the branch version lock before reading the latest version', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));

    await service.execute(authUser, 'menu-1', {});

    expect(executeRawMock).toHaveBeenCalledTimes(1);
    expect(executeRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      menuFindFirstMock.mock.invocationCallOrder[0],
    );
  });

  it('answers 409 instead of 500 when the version unique index trips', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));
    transactionMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.execute(authUser, 'menu-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('points the copied media rows at the same immutable storage object', async () => {
    const source = sourceMenu(MenuStatus.DRAFT);
    source.categories[1].items[0].media[0].url = 'https://cdn/x.jpg';
    findUniqueMock.mockResolvedValue(source);

    await service.execute(authUser, 'menu-1', {});

    const media = (mediaCreateManyMock.mock.calls[0] as [CreateManyArgs])[0]
      .data;
    expect(media[0].url).toBe('https://cdn/x.jpg');
  });

  it('never writes to the source menu and works from DRAFT and ARCHIVED too', async () => {
    for (const status of [MenuStatus.DRAFT, MenuStatus.ARCHIVED]) {
      findUniqueMock.mockResolvedValue(sourceMenu(status));
      await service.execute(authUser, 'menu-1', {});
    }

    expect(menuCreateMock).toHaveBeenCalledTimes(2);
    expect(menuCreateMock.mock.calls[0][0]).toMatchObject({
      data: { status: MenuStatus.DRAFT },
    });
    expect(menuCreateMock.mock.calls[1][0]).toMatchObject({
      data: { status: MenuStatus.DRAFT },
    });
  });

  it('uses the provided name and truncates the default one to 120 characters', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));
    await service.execute(authUser, 'menu-1', { name: '  Carta nueva  ' });
    expect(menuCreateMock.mock.calls[0][0]).toMatchObject({
      data: { name: 'Carta nueva' },
    });

    findUniqueMock.mockResolvedValue({
      ...sourceMenu(MenuStatus.DRAFT),
      name: 'x'.repeat(120),
    });
    await service.execute(authUser, 'menu-1', {});
    const longName = (
      menuCreateMock.mock.calls[1][0] as { data: { name: string } }
    ).data.name;
    expect(longName).toHaveLength(120);
    expect(longName.endsWith(' (copia)')).toBe(true);
  });

  it('skips empty createMany calls for a menu without items', async () => {
    findUniqueMock.mockResolvedValue({
      ...sourceMenu(MenuStatus.DRAFT),
      categories: [],
    });
    translationFindManyMock.mockResolvedValue([]);

    await service.execute(authUser, 'menu-1', {});

    expect(categoryCreateManyMock).not.toHaveBeenCalled();
    expect(itemCreateManyMock).not.toHaveBeenCalled();
    expect(mediaCreateManyMock).not.toHaveBeenCalled();
    expect(modifierCreateManyMock).not.toHaveBeenCalled();
    expect(translationCreateManyMock).not.toHaveBeenCalled();
  });

  it('rejects users without access to the branch', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.PUBLISHED));
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, 'menu-1', {})).rejects.toThrow(
      ForbiddenException,
    );
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown menu', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'nope', {})).rejects.toThrow(
      NotFoundException,
    );
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('propagates a failure inside the transaction without returning a menu', async () => {
    findUniqueMock.mockResolvedValue(sourceMenu(MenuStatus.DRAFT));
    itemCreateManyMock.mockRejectedValue(new Error('boom'));

    await expect(service.execute(authUser, 'menu-1', {})).rejects.toThrow(
      'boom',
    );
    expect(executeDetailMock).not.toHaveBeenCalled();
  });
});
