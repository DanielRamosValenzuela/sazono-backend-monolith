import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListModifierGroupsService } from './list-modifier-groups.service';

describe('ListModifierGroupsService', () => {
  const authUser = { profileId: 'staff-1' } as JwtPayload;
  const groupFindMany = jest.fn();
  const translationFindMany = jest.fn();
  const ensureAccess = jest.fn();
  const service = new ListModifierGroupsService(
    {
      modifierGroup: { findMany: groupFindMany },
      translation: { findMany: translationFindMany },
    } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  const option = (id: string, childGroups: unknown[] = []) => ({
    id,
    name: id,
    priceDelta: { toString: () => '0' },
    isAvailable: true,
    sortOrder: 0,
    imageUrl: null,
    childGroups,
  });
  const group = (id: string, options: unknown[]) => ({
    id,
    branchId: 'branch-1',
    parentOptionId: null,
    name: id,
    selectionType: 'ONE',
    minSelect: 0,
    maxSelect: 1,
    isRequired: false,
    sortOrder: 0,
    options,
  });
  const row = (entityId: string, translatedValue: string) => ({
    entityId,
    locale: 'en',
    fieldName: 'name',
    translatedValue,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccess.mockResolvedValue(undefined);
  });

  it('adds translations to groups, options, child groups and their options', async () => {
    groupFindMany.mockResolvedValue([
      group('g1', [option('o1', [group('g2', [option('o2')])])]),
    ]);
    translationFindMany.mockResolvedValue([
      row('g1', 'G1'),
      row('o1', 'O1'),
      row('g2', 'G2'),
    ]);

    const [mapped] = await service.execute(authUser, { branchId: 'branch-1' });
    const child = mapped.options[0].childGroups[0];

    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(translationFindMany).toHaveBeenCalledWith({
      where: { entityId: { in: ['g1', 'o1', 'g2', 'o2'] } },
    });
    expect(mapped.translations).toEqual([
      { locale: 'en', name: 'G1', description: null },
    ]);
    expect(mapped.options[0].translations?.[0].name).toBe('O1');
    expect(child.translations?.[0].name).toBe('G2');
    expect(child.options[0].translations).toEqual([]);
  });

  it('does not query translations when there are no groups', async () => {
    groupFindMany.mockResolvedValue([]);

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).resolves.toEqual([]);
    expect(translationFindMany).not.toHaveBeenCalled();
  });
});
