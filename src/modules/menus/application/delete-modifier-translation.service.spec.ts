import type { NotFoundException } from '@nestjs/common';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteModifierTranslationService } from './delete-modifier-translation.service';

describe('DeleteModifierTranslationService', () => {
  const groupFindUniqueMock = jest.fn();
  const optionFindUniqueMock = jest.fn();
  const deleteManyMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const cacheSetMock = jest.fn();

  const prisma = {
    modifierGroup: { findUnique: groupFindUniqueMock },
    modifierOption: { findUnique: optionFindUniqueMock },
    translation: { deleteMany: deleteManyMock },
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const cache = {
    get: jest.fn(),
    set: cacheSetMock,
    delete: jest.fn(),
  } as unknown as CacheStore;
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: DeleteModifierTranslationService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeleteModifierTranslationService(
      prisma,
      branchAccessService,
      cache,
    );
    ensureAccessMock.mockResolvedValue({});
    groupFindUniqueMock.mockResolvedValue({ id: 'g-1', branchId: 'branch-1' });
    optionFindUniqueMock.mockResolvedValue({
      id: 'o-1',
      modifierGroup: { branchId: 'branch-1' },
    });
  });

  it('deletes by entity and normalized locale and invalidates the cache when a row was removed', async () => {
    deleteManyMock.mockResolvedValue({ count: 1 });

    await service.executeForGroup(authUser, 'g-1', 'EN');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { entityId: 'g-1', locale: 'en' },
    });
    expect(cacheSetMock).toHaveBeenCalledTimes(1);
  });

  it('is idempotent and skips the invalidation when nothing was deleted', async () => {
    deleteManyMock.mockResolvedValue({ count: 0 });

    await expect(
      service.executeForOption(authUser, 'o-1', 'en'),
    ).resolves.toBeUndefined();
    expect(cacheSetMock).not.toHaveBeenCalled();
  });

  it('rejects users without access before deleting', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.executeForGroup(authUser, 'g-1', 'en'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it('returns 404 with a stable code when the entity is missing', async () => {
    groupFindUniqueMock.mockResolvedValue(null);
    optionFindUniqueMock.mockResolvedValue(null);

    const group = await service
      .executeForGroup(authUser, 'g-x', 'en')
      .catch((error: unknown) => error);
    const option = await service
      .executeForOption(authUser, 'o-x', 'en')
      .catch((error: unknown) => error);

    expect((group as NotFoundException).getResponse()).toMatchObject({
      code: 'MODIFIER_GROUP_NOT_FOUND',
    });
    expect((option as NotFoundException).getResponse()).toMatchObject({
      code: 'MODIFIER_OPTION_NOT_FOUND',
    });
  });

  it('rejects unsupported locales with a stable code', async () => {
    const failure = await service
      .executeForGroup(authUser, 'g-1', 'fr')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect((failure as BadRequestException).getResponse()).toMatchObject({
      code: 'TRANSLATION_LOCALE_UNSUPPORTED',
    });
    expect(deleteManyMock).not.toHaveBeenCalled();
  });
});
