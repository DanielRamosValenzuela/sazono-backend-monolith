import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { MENU_AVAILABILITY_ROLES } from './menu-access-roles';
import { UpdateModifierOptionAvailabilityService } from './update-modifier-option-availability.service';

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

const optionRow = (isAvailable = true) => ({
  id: 'option-1',
  name: 'Papas',
  priceDelta: { toString: () => '500' },
  isAvailable,
  sortOrder: 0,
  imageUrl: null,
  modifierGroup: { branchId: 'branch-1' },
});

const setup = (row: unknown) => {
  const optionUpdate = jest.fn().mockResolvedValue({
    ...optionRow(false),
    modifierGroup: undefined,
  });
  const tx = { modifierOption: { update: optionUpdate } };
  const prisma = {
    modifierOption: { findUnique: jest.fn().mockResolvedValue(row) },
    $transaction: jest.fn((callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;
  const ensureAccess = jest.fn().mockResolvedValue({
    staffUserId: 'staff-1',
    restaurantId: 'restaurant-1',
    branchId: 'branch-1',
    roles: [Role.KITCHEN],
  });
  const record = jest.fn().mockResolvedValue(undefined);
  const cache = createCache();
  const service = new UpdateModifierOptionAvailabilityService(
    prisma,
    { ensureAccess } as unknown as BranchAccessService,
    { record } as unknown as AuditService,
    cache,
  );

  return { service, optionUpdate, tx, ensureAccess, record, cache };
};

describe('UpdateModifierOptionAvailabilityService', () => {
  it('marks an option sold out and audits it in the same transaction', async () => {
    const { service, optionUpdate, tx, ensureAccess, record } = setup(
      optionRow(true),
    );

    const result = await service.execute(authUser, 'option-1', {
      isAvailable: false,
    });

    expect(result.isAvailable).toBe(false);
    expect(result.modifierOptionId).toBe('option-1');
    expect(ensureAccess).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      MENU_AVAILABILITY_ROLES,
    );
    expect(optionUpdate).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { isAvailable: false },
    });
    expect(record).toHaveBeenCalledWith(tx, {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: Role.KITCHEN,
      action: 'MODIFIER_OPTION_AVAILABILITY_CHANGED',
      entityType: 'MODIFIER_OPTION',
      entityId: 'option-1',
      before: { isAvailable: true },
      after: { isAvailable: false },
    });
  });

  it('invalidates the QR menu cache of the branch only after a real change commits', async () => {
    const changed = setup(optionRow(true));

    await changed.service.execute(authUser, 'option-1', { isAvailable: false });

    expect(await changed.cache.get('qr-menu-stamp:branch-1')).toEqual(
      expect.any(String),
    );

    const unchanged = setup(optionRow(false));

    await unchanged.service.execute(authUser, 'option-1', {
      isAvailable: false,
    });

    expect(await unchanged.cache.get('qr-menu-stamp:branch-1')).toBeUndefined();

    const failed = setup(optionRow(true));
    failed.optionUpdate.mockRejectedValue(new Error('db down'));

    await expect(
      failed.service.execute(authUser, 'option-1', { isAvailable: false }),
    ).rejects.toThrow('db down');
    expect(await failed.cache.get('qr-menu-stamp:branch-1')).toBeUndefined();
  });

  it('propagates the branch access denial without writing', async () => {
    const { service, optionUpdate, ensureAccess } = setup(optionRow());
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'option-1', { isAvailable: false }),
    ).rejects.toThrow(ForbiddenException);
    expect(optionUpdate).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown option', async () => {
    const { service } = setup(null);

    await expect(
      service.execute(authUser, 'option-1', { isAvailable: true }),
    ).rejects.toThrow(NotFoundException);
  });

  it('does not write or audit when the flag already has that value', async () => {
    const { service, optionUpdate, record } = setup(optionRow(false));

    const result = await service.execute(authUser, 'option-1', {
      isAvailable: false,
    });

    expect(result.isAvailable).toBe(false);
    expect(optionUpdate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});
