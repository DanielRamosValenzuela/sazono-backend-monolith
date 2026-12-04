import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { MENU_AVAILABILITY_ROLES } from './menu-access-roles';
import { UpdateMenuItemAvailabilityService } from './update-menu-item-availability.service';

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

const itemRow = (status: MenuStatus, isAvailable = true) => ({
  id: 'item-1',
  isAvailable,
  menuCategory: { menu: { branchId: 'branch-1', status } },
});

const setup = (row: unknown, roles: Role[] = [Role.CASHIER]) => {
  const itemUpdate = jest.fn().mockResolvedValue({});
  const tx = { menuItem: { update: itemUpdate } };
  const prisma = {
    menuItem: { findUnique: jest.fn().mockResolvedValue(row) },
    $transaction: jest.fn((callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;
  const ensureAccess = jest.fn().mockResolvedValue({
    staffUserId: 'staff-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
    roles,
  });
  const record = jest.fn().mockResolvedValue(undefined);
  const cache = createCache();
  const service = new UpdateMenuItemAvailabilityService(
    prisma,
    { ensureAccess } as unknown as BranchAccessService,
    { record } as unknown as AuditService,
    cache,
  );

  return { service, itemUpdate, tx, ensureAccess, record, cache };
};

describe('UpdateMenuItemAvailabilityService', () => {
  it.each([MenuStatus.PUBLISHED, MenuStatus.DRAFT])(
    'marks an item sold out on a %s menu, touching only isAvailable and auditing in the same transaction',
    async (status) => {
      const { service, itemUpdate, tx, ensureAccess, record } = setup(
        itemRow(status),
      );

      const result = await service.execute(authUser, 'item-1', {
        isAvailable: false,
      });

      expect(result).toEqual({ menuItemId: 'item-1', isAvailable: false });
      expect(ensureAccess).toHaveBeenCalledWith(
        authUser,
        'branch-1',
        MENU_AVAILABILITY_ROLES,
      );
      expect(itemUpdate).toHaveBeenCalledWith({
        where: { id: 'item-1' },
        data: { isAvailable: false },
      });
      expect(record).toHaveBeenCalledWith(tx, {
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        actorStaffUserId: 'staff-1',
        actorRole: Role.CASHIER,
        action: 'MENU_ITEM_AVAILABILITY_CHANGED',
        entityType: 'MENU_ITEM',
        entityId: 'item-1',
        before: { isAvailable: true },
        after: { isAvailable: false },
      });
    },
  );

  it('allows ADMIN, SUPERVISOR, CASHIER, KITCHEN and BAR but not WAITER', () => {
    expect(MENU_AVAILABILITY_ROLES).toEqual(
      expect.arrayContaining([
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.CASHIER,
        Role.KITCHEN,
        Role.BAR,
      ]),
    );
    expect(MENU_AVAILABILITY_ROLES).not.toContain(Role.WAITER);
  });

  it('propagates the branch access denial without writing', async () => {
    const { service, itemUpdate, ensureAccess, record } = setup(
      itemRow(MenuStatus.PUBLISHED),
    );
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'item-1', { isAvailable: false }),
    ).rejects.toThrow(ForbiddenException);
    expect(itemUpdate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses archived menus with 409', async () => {
    const { service, itemUpdate } = setup(itemRow(MenuStatus.ARCHIVED));

    await expect(
      service.execute(authUser, 'item-1', { isAvailable: false }),
    ).rejects.toThrow(ConflictException);
    expect(itemUpdate).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown item', async () => {
    const { service } = setup(null);

    await expect(
      service.execute(authUser, 'item-1', { isAvailable: false }),
    ).rejects.toThrow(NotFoundException);
  });

  it('does not write or audit when the flag already has that value', async () => {
    const { service, itemUpdate, record } = setup(
      itemRow(MenuStatus.PUBLISHED, false),
    );

    const result = await service.execute(authUser, 'item-1', {
      isAvailable: false,
    });

    expect(result).toEqual({ menuItemId: 'item-1', isAvailable: false });
    expect(itemUpdate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('invalidates the QR menu cache of the branch only after a real change commits', async () => {
    const changed = setup(itemRow(MenuStatus.PUBLISHED));

    await changed.service.execute(authUser, 'item-1', { isAvailable: false });

    expect(await changed.cache.get('qr-menu-stamp:branch-1')).toEqual(
      expect.any(String),
    );

    const unchanged = setup(itemRow(MenuStatus.PUBLISHED, false));

    await unchanged.service.execute(authUser, 'item-1', {
      isAvailable: false,
    });

    expect(await unchanged.cache.get('qr-menu-stamp:branch-1')).toBeUndefined();

    const failed = setup(itemRow(MenuStatus.PUBLISHED));
    failed.itemUpdate.mockRejectedValue(new Error('db down'));

    await expect(
      failed.service.execute(authUser, 'item-1', { isAvailable: false }),
    ).rejects.toThrow('db down');
    expect(await failed.cache.get('qr-menu-stamp:branch-1')).toBeUndefined();
  });

  it('records the strongest allowed role of the actor', async () => {
    const { service, record } = setup(itemRow(MenuStatus.PUBLISHED), [
      Role.KITCHEN,
      Role.SUPERVISOR,
    ]);

    await service.execute(authUser, 'item-1', { isAvailable: false });

    expect(record.mock.calls[0][1].actorRole).toBe(Role.SUPERVISOR);
  });
});
