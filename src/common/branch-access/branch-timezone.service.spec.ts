import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import type { PrismaService } from '../prisma/prisma.service';
import { BranchTimezoneService } from './branch-timezone.service';

describe('BranchTimezoneService', () => {
  const findUnique = jest.fn();
  const findMany = jest.fn();
  let service: BranchTimezoneService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new BranchTimezoneService(
      { branch: { findUnique, findMany } } as unknown as PrismaService,
      new InMemoryCacheStore(),
    );
    findUnique.mockResolvedValue({
      restaurant: { timezone: 'America/Santiago' },
      settings: { businessDayStartHour: 4 },
    });
  });

  it('reads the time zone with one query and serves the next calls from the cache', async () => {
    await expect(service.find('branch-1')).resolves.toBe('America/Santiago');
    await expect(service.find('branch-1')).resolves.toBe('America/Santiago');

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'branch-1' },
      select: {
        restaurant: { select: { timezone: true } },
        settings: { select: { businessDayStartHour: true } },
      },
    });
  });

  it('serves the business day start hour from the same cached read and defaults it without settings', async () => {
    await expect(service.findClock('branch-1')).resolves.toEqual({
      timeZone: 'America/Santiago',
      businessDayStartHour: 4,
    });
    await service.findClock('branch-1');

    expect(findUnique).toHaveBeenCalledTimes(1);

    findUnique.mockResolvedValueOnce({
      restaurant: { timezone: 'America/Santiago' },
      settings: null,
    });

    await expect(service.findClock('branch-2')).resolves.toEqual({
      timeZone: 'America/Santiago',
      businessDayStartHour: 4,
    });
  });

  it('forgets a single branch after its settings change', async () => {
    await service.findClock('branch-1');
    findUnique.mockResolvedValue({
      restaurant: { timezone: 'America/Santiago' },
      settings: { businessDayStartHour: 0 },
    });

    await service.invalidateBranch('branch-1');

    await expect(service.findClock('branch-1')).resolves.toEqual({
      timeZone: 'America/Santiago',
      businessDayStartHour: 0,
    });
  });

  it('keeps one cache entry per branch', async () => {
    await service.find('branch-1');
    await service.find('branch-2');

    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('does not cache a missing branch', async () => {
    findUnique.mockResolvedValueOnce(null);

    await expect(service.find('branch-9')).resolves.toBeNull();
    await expect(service.find('branch-9')).resolves.toBe('America/Santiago');

    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('forgets every branch of a restaurant after its time zone changes', async () => {
    findMany.mockResolvedValue([{ id: 'branch-1' }, { id: 'branch-2' }]);
    await service.find('branch-1');
    await service.find('branch-2');
    findUnique.mockResolvedValue({
      restaurant: { timezone: 'America/Punta_Arenas' },
      settings: null,
    });

    await service.invalidateRestaurant('restaurant-1');

    expect(findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'restaurant-1' },
      select: { id: true },
    });
    await expect(service.find('branch-1')).resolves.toBe(
      'America/Punta_Arenas',
    );
    await expect(service.find('branch-2')).resolves.toBe(
      'America/Punta_Arenas',
    );
  });
});
