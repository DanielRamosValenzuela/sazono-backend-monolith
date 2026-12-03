import { InMemoryCacheStore } from '../cache/in-memory-cache.store';
import { BranchFloorSettingsService } from './branch-floor-settings.service';

function build(row: unknown) {
  const findUnique = jest.fn().mockResolvedValue(row);
  const service = new BranchFloorSettingsService(
    { branchSettings: { findUnique } } as never,
    new InMemoryCacheStore(),
  );

  return { service, findUnique };
}

describe('BranchFloorSettingsService', () => {
  it('reads the settings once and serves repeated polls from the cache', async () => {
    const { service, findUnique } = build({
      tableAssignmentEnabled: true,
      autoDeliverAfterMinutes: 15,
      partialDeliveryEnabled: false,
    });

    await expect(service.find('branch-1')).resolves.toEqual({
      tableAssignmentEnabled: true,
      autoDeliverAfterMinutes: 15,
      partialDeliveryEnabled: false,
    });
    await service.find('branch-1');
    await service.find('branch-1');

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { branchId: 'branch-1' },
      select: {
        tableAssignmentEnabled: true,
        autoDeliverAfterMinutes: true,
        partialDeliveryEnabled: true,
      },
    });
  });

  it('falls back to the defaults for a branch without a settings row', async () => {
    const { service } = build(null);

    await expect(service.find('branch-1')).resolves.toEqual({
      tableAssignmentEnabled: false,
      autoDeliverAfterMinutes: null,
      partialDeliveryEnabled: true,
    });
  });

  it('reads again after the branch is invalidated', async () => {
    const { service, findUnique } = build({
      tableAssignmentEnabled: false,
      autoDeliverAfterMinutes: null,
    });

    await service.find('branch-1');
    await service.invalidate('branch-1');
    await service.find('branch-1');
    await service.find('branch-2');

    expect(findUnique).toHaveBeenCalledTimes(3);
  });
});
