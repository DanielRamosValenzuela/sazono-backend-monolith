import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Prisma, Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { SetCategoryAvailabilityDto } from '../presentation/http/dto/menus.dto';
import { SetMenuCategoryAvailabilityService } from './set-menu-category-availability.service';
import { qrMenuCacheKey } from './qr-menu-cache';

const authUser = { profileId: 'staff-1' } as JwtPayload;

const createCache = (): CacheStore => {
  const entries = new Map<string, unknown>();

  return {
    get: <T>(key: string) => Promise.resolve(entries.get(key) as T | undefined),
    set: (key: string, value: unknown) => {
      entries.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      entries.delete(key);
      return Promise.resolve();
    },
  };
};

const breakfast = { days: [1, 2, 3, 4, 5], from: '07:00', until: '12:00' };

const categoryRow = (
  status: MenuStatus = MenuStatus.PUBLISHED,
  availability: unknown = null,
) => ({
  id: 'category-1',
  menuId: 'menu-1',
  availability,
  menu: { branchId: 'branch-1', status },
});

const dtoOf = (availability: unknown) =>
  ({ availability }) as unknown as SetCategoryAvailabilityDto;

const setup = (row: unknown) => {
  const categoryUpdate = jest.fn().mockResolvedValue({});
  const tx = { menuCategory: { update: categoryUpdate } };
  const calls: string[] = [];
  const transaction = jest.fn((callback: (client: unknown) => unknown) =>
    callback(tx),
  );
  const prisma = {
    menuCategory: { findUnique: jest.fn().mockResolvedValue(row) },
    $transaction: transaction,
  } as unknown as PrismaService;
  const ensureAccess = jest.fn().mockImplementation(() => {
    calls.push('ensureAccess');

    return Promise.resolve({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
  });
  const record = jest.fn().mockResolvedValue(undefined);
  const cache = createCache();
  const cacheSet = jest.spyOn(cache, 'set');
  const service = new SetMenuCategoryAvailabilityService(
    prisma,
    { ensureAccess } as unknown as BranchAccessService,
    { record } as unknown as AuditService,
    cache,
  );

  return {
    service,
    transaction,
    categoryUpdate,
    tx,
    ensureAccess,
    record,
    cache,
    cacheSet,
    calls,
  };
};

describe('SetMenuCategoryAvailabilityService', () => {
  it.each([MenuStatus.DRAFT, MenuStatus.PUBLISHED])(
    'stores the normalized window on a %s menu, audits in the same transaction and invalidates the QR cache',
    async (status) => {
      const { service, categoryUpdate, tx, ensureAccess, record, cacheSet } =
        setup(categoryRow(status));

      const result = await service.execute(
        authUser,
        'category-1',
        dtoOf({ days: [5, 3, 1, 3], from: '07:00', until: '12:00' }),
      );

      expect(result).toEqual({
        menuCategoryId: 'category-1',
        menuId: 'menu-1',
        availability: { days: [1, 3, 5], from: '07:00', until: '12:00' },
      });
      expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
        Role.ADMIN,
      ]);
      expect(categoryUpdate).toHaveBeenCalledWith({
        where: { id: 'category-1' },
        data: {
          availability: { days: [1, 3, 5], from: '07:00', until: '12:00' },
        },
      });
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(tx, {
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: 'staff-1',
        actorRole: Role.ADMIN,
        action: 'MENU_CATEGORY_AVAILABILITY_CHANGED',
        entityType: 'MENU_CATEGORY',
        entityId: 'category-1',
        before: { availability: null },
        after: {
          availability: { days: [1, 3, 5], from: '07:00', until: '12:00' },
        },
      });
      expect(cacheSet).toHaveBeenCalledTimes(1);
      expect(cacheSet.mock.calls[0][0]).toBe('qr-menu-stamp:branch-1');
    },
  );

  it('changes the QR cache key so the next menu read rebuilds', async () => {
    const { service, cache } = setup(categoryRow());
    const before = await qrMenuCacheKey(cache, 'branch-1', 'menu-1', 1, 'es');

    await service.execute(authUser, 'category-1', dtoOf(breakfast));

    expect(await qrMenuCacheKey(cache, 'branch-1', 'menu-1', 1, 'es')).not.toBe(
      before,
    );
  });

  it('accepts a days-only window and fills the missing keys with null', async () => {
    const { service, categoryUpdate } = setup(categoryRow());

    const result = await service.execute(
      authUser,
      'category-1',
      dtoOf({ days: [6, 7] }),
    );

    expect(result.availability).toEqual({
      days: [6, 7],
      from: null,
      until: null,
    });
    expect(categoryUpdate.mock.calls[0][0].data.availability).toEqual({
      days: [6, 7],
      from: null,
      until: null,
    });
  });

  it('accepts a window that crosses midnight', async () => {
    const { service } = setup(categoryRow());

    const result = await service.execute(
      authUser,
      'category-1',
      dtoOf({ from: '20:00', until: '02:00' }),
    );

    expect(result.availability).toEqual({
      days: null,
      from: '20:00',
      until: '02:00',
    });
  });

  it('removes the window with Prisma.DbNull and audits the previous value', async () => {
    const { service, categoryUpdate, record, tx } = setup(
      categoryRow(MenuStatus.PUBLISHED, breakfast),
    );

    const result = await service.execute(authUser, 'category-1', dtoOf(null));

    expect(result.availability).toBeNull();
    expect(categoryUpdate).toHaveBeenCalledWith({
      where: { id: 'category-1' },
      data: { availability: Prisma.DbNull },
    });
    expect(record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        before: { availability: breakfast },
        after: { availability: null },
      }),
    );
  });

  it.each([
    ['the same window', breakfast, breakfast],
    [
      'the same window with unordered days',
      breakfast,
      { ...breakfast, days: [5, 4, 3, 2, 1] },
    ],
    ['removing a window that is not set', null, null],
  ])(
    'answers 200 without writing, auditing or invalidating when %s',
    async (_label, stored, requested) => {
      const { service, transaction, record, cacheSet } = setup(
        categoryRow(MenuStatus.PUBLISHED, stored),
      );

      const result = await service.execute(
        authUser,
        'category-1',
        dtoOf(requested),
      );

      expect(result.availability).toEqual(stored);
      expect(transaction).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
      expect(cacheSet).not.toHaveBeenCalled();
    },
  );

  it('treats a corrupt stored value as no window and replaces it', async () => {
    const { service, categoryUpdate } = setup(
      categoryRow(MenuStatus.DRAFT, 'garbage'),
    );

    await service.execute(authUser, 'category-1', dtoOf(breakfast));

    expect(categoryUpdate).toHaveBeenCalledTimes(1);
  });

  it('answers 404 MENU_CATEGORY_NOT_FOUND for an unknown category without checking access', async () => {
    const { service, ensureAccess } = setup(null);

    await expect(
      service.execute(authUser, 'category-1', dtoOf(breakfast)),
    ).rejects.toMatchObject({
      constructor: NotFoundException,
      response: expect.objectContaining({ code: 'MENU_CATEGORY_NOT_FOUND' }),
    });
    expect(ensureAccess).not.toHaveBeenCalled();
  });

  it('rejects a caller that is not ADMIN of the branch before writing', async () => {
    const { service, ensureAccess, categoryUpdate, record, cacheSet } =
      setup(categoryRow());
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'category-1', dtoOf(breakfast)),
    ).rejects.toThrow(ForbiddenException);
    expect(categoryUpdate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(cacheSet).not.toHaveBeenCalled();
  });

  it('checks access before the archived conflict so outsiders learn nothing about the menu', async () => {
    const { service, ensureAccess } = setup(categoryRow(MenuStatus.ARCHIVED));
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'category-1', dtoOf(breakfast)),
    ).rejects.toThrow(ForbiddenException);
  });

  it('answers 409 MENU_CATEGORY_MENU_ARCHIVED for an archived menu', async () => {
    const { service, ensureAccess, categoryUpdate } = setup(
      categoryRow(MenuStatus.ARCHIVED),
    );

    await expect(
      service.execute(authUser, 'category-1', dtoOf(breakfast)),
    ).rejects.toMatchObject({
      constructor: ConflictException,
      response: expect.objectContaining({
        code: 'MENU_CATEGORY_MENU_ARCHIVED',
      }),
    });
    expect(ensureAccess).toHaveBeenCalled();
    expect(categoryUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['only from', { from: '07:00' }, 'CATEGORY_AVAILABILITY_ONLY_ONE_TIME'],
    [
      'only until',
      { until: '12:00', days: [1] },
      'CATEGORY_AVAILABILITY_ONLY_ONE_TIME',
    ],
    [
      'same from and until',
      { from: '07:00', until: '07:00' },
      'CATEGORY_AVAILABILITY_SAME_TIME',
    ],
    ['nothing restricted', {}, 'CATEGORY_AVAILABILITY_NO_RESTRICTION'],
    [
      'null keys',
      { days: null, from: null, until: null },
      'CATEGORY_AVAILABILITY_NO_RESTRICTION',
    ],
    [
      'all seven days without hours',
      { days: [1, 2, 3, 4, 5, 6, 7] },
      'CATEGORY_AVAILABILITY_NO_RESTRICTION',
    ],
  ])('rejects %s with %s', async (_label, requested, code) => {
    const { service, categoryUpdate, record, cacheSet } = setup(categoryRow());

    const error: unknown = await service
      .execute(authUser, 'category-1', dtoOf(requested))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual(
      expect.objectContaining({ code, message: expect.any(String) }),
    );
    expect(categoryUpdate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(cacheSet).not.toHaveBeenCalled();
  });

  it('keeps all seven days when hours are set', async () => {
    const { service } = setup(categoryRow());

    const result = await service.execute(
      authUser,
      'category-1',
      dtoOf({ days: [1, 2, 3, 4, 5, 6, 7], from: '07:00', until: '12:00' }),
    );

    expect(result.availability?.days).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('answers the defensive FORMAT failure with CATEGORY_AVAILABILITY_INVALID', async () => {
    const { service } = setup(categoryRow());

    await expect(
      service.execute(authUser, 'category-1', dtoOf('not an object')),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CATEGORY_AVAILABILITY_INVALID',
      }),
    });
  });

  it('calls ensureAccess before normalizing the request', async () => {
    const { service, calls } = setup(categoryRow());

    await service
      .execute(authUser, 'category-1', dtoOf({ from: '07:00' }))
      .catch(() => undefined);

    expect(calls).toEqual(['ensureAccess']);
  });
});
