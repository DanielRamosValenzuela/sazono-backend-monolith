import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { InMemoryCacheStore } from '../../../common/cache/in-memory-cache.store';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { BranchAttentionPrismaRepository } from '../infrastructure/prisma/branch-attention.prisma.repository';
import { GetBranchAttentionService } from './get-branch-attention.service';

describe('GetBranchAttentionService', () => {
  const none = { count: 0, samples: [] as string[] };
  const taxDocumentsFailed = jest.fn();
  const printersOffline = jest.fn();
  const terminalChargesUnknown = jest.fn();
  const paymentAccountErrors = jest.fn();
  const staleTables = jest.fn();
  const unavailableMenuItems = jest.fn();
  const repository = {
    taxDocumentsFailed,
    printersOffline,
    terminalChargesUnknown,
    paymentAccountErrors,
    staleTables,
    unavailableMenuItems,
  } as unknown as BranchAttentionPrismaRepository;
  const ensureAccess = jest.fn();
  const branchAccess = { ensureAccess } as unknown as BranchAccessService;
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: GetBranchAttentionService;

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccess.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
    });
    for (const mock of [
      taxDocumentsFailed,
      printersOffline,
      terminalChargesUnknown,
      paymentAccountErrors,
      staleTables,
      unavailableMenuItems,
    ]) {
      mock.mockResolvedValue(none);
    }
    service = new GetBranchAttentionService(
      branchAccess,
      repository,
      new InMemoryCacheStore(),
    );
  });

  it('is restricted to admins and supervisors of the branch', async () => {
    await service.execute(authUser, 'branch-1');

    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.SUPERVISOR,
    ]);
  });

  it('does not touch the database when access is denied', async () => {
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, 'branch-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(taxDocumentsFailed).not.toHaveBeenCalled();
  });

  it('returns an empty list when nothing needs attention', async () => {
    await expect(service.execute(authUser, 'branch-1')).resolves.toEqual({
      items: [],
    });
  });

  it('lists only kinds with a positive count, in the contract order, with their samples', async () => {
    staleTables.mockResolvedValue({ count: 2, samples: ['Mesa 1', 'Mesa 4'] });
    taxDocumentsFailed.mockResolvedValue({ count: 1, samples: ['Mesa 2'] });
    unavailableMenuItems.mockResolvedValue({ count: 3, samples: [] });

    await expect(service.execute(authUser, 'branch-1')).resolves.toEqual({
      items: [
        { kind: 'TAX_DOCUMENTS_FAILED', count: 1, samples: ['Mesa 2'] },
        { kind: 'STALE_TABLES', count: 2, samples: ['Mesa 1', 'Mesa 4'] },
        { kind: 'UNAVAILABLE_MENU_ITEMS', count: 3 },
      ],
    });
  });

  it('scopes the payment account check to the restaurant of the caller and the rest to the branch', async () => {
    await service.execute(authUser, 'branch-1');

    expect(paymentAccountErrors).toHaveBeenCalledWith(
      'restaurant-1',
      expect.any(Date),
    );
    expect(printersOffline).toHaveBeenCalledWith('branch-1');
    expect(taxDocumentsFailed).toHaveBeenCalledWith(
      'branch-1',
      expect.any(Date),
    );
  });

  it('starts every query before any of them resolves', async () => {
    const releases: Array<() => void> = [];
    const pending = () =>
      new Promise<typeof none>((resolve) => {
        releases.push(() => resolve(none));
      });

    for (const mock of [
      taxDocumentsFailed,
      printersOffline,
      terminalChargesUnknown,
      paymentAccountErrors,
      staleTables,
      unavailableMenuItems,
    ]) {
      mock.mockImplementation(pending);
    }

    const result = service.execute(authUser, 'branch-1');
    await new Promise((resolve) => setImmediate(resolve));

    expect(releases).toHaveLength(6);
    releases.forEach((release) => release());
    await expect(result).resolves.toEqual({ items: [] });
  });

  it('serves repeated reads of the same branch from the cache and keeps branches apart', async () => {
    await service.execute(authUser, 'branch-1');
    await service.execute(authUser, 'branch-1');

    expect(printersOffline).toHaveBeenCalledTimes(1);

    await service.execute(authUser, 'branch-2');

    expect(printersOffline).toHaveBeenCalledTimes(2);
    expect(ensureAccess).toHaveBeenCalledTimes(3);
  });

  it('refreshes after the cache window', async () => {
    jest.useFakeTimers();

    try {
      await service.execute(authUser, 'branch-1');
      jest.advanceTimersByTime(15_001);
      await service.execute(authUser, 'branch-1');

      expect(printersOffline).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not cache a failed load', async () => {
    printersOffline.mockRejectedValueOnce(new Error('db down'));

    await expect(service.execute(authUser, 'branch-1')).rejects.toThrow(
      'db down',
    );
    await expect(service.execute(authUser, 'branch-1')).resolves.toEqual({
      items: [],
    });
  });

  it('loadCached skips the access check, shares the cache and shares the in-flight load', async () => {
    const [first, second] = await Promise.all([
      service.loadCached('branch-9', 'restaurant-1'),
      service.loadCached('branch-9', 'restaurant-1'),
    ]);

    await service.loadCached('branch-9', 'restaurant-1');

    expect(first).toBe(second);
    expect(ensureAccess).not.toHaveBeenCalled();
    expect(printersOffline).toHaveBeenCalledTimes(1);
    expect(paymentAccountErrors).toHaveBeenCalledWith(
      'restaurant-1',
      expect.any(Date),
    );
  });
});
