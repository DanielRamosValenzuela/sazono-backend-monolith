import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Role, TranslationEntityType } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { UpsertModifierTranslationService } from './upsert-modifier-translation.service';

describe('UpsertModifierTranslationService', () => {
  const groupFindUniqueMock = jest.fn();
  const optionFindUniqueMock = jest.fn();
  const upsertMock = jest.fn();
  const executeRawMock = jest.fn();
  const transactionMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const cacheSetMock = jest.fn();
  const calls: string[] = [];

  const prisma = {
    modifierGroup: { findUnique: groupFindUniqueMock },
    modifierOption: { findUnique: optionFindUniqueMock },
    $transaction: transactionMock,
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

  let service: UpsertModifierTranslationService;

  beforeEach(() => {
    jest.clearAllMocks();
    calls.length = 0;
    service = new UpsertModifierTranslationService(
      prisma,
      branchAccessService,
      cache,
    );
    ensureAccessMock.mockResolvedValue({});
    executeRawMock.mockImplementation(() => {
      calls.push('lock');
      return Promise.resolve(1);
    });
    upsertMock.mockImplementation(() => {
      calls.push('upsert');
      return Promise.resolve({});
    });
    cacheSetMock.mockImplementation(() => {
      calls.push('invalidate');
      return Promise.resolve();
    });
    transactionMock.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) => {
        const result = await callback({
          $executeRaw: executeRawMock,
          translation: { upsert: upsertMock },
        });
        calls.push('commit');
        return result;
      },
    );
  });

  it('upserts a group translation: normalizes EN, locks, upserts, then invalidates after the commit', async () => {
    groupFindUniqueMock.mockResolvedValue({ id: 'g-1', branchId: 'branch-1' });

    const result = await service.executeForGroup(authUser, 'g-1', 'EN', {
      name: '  Doneness  ',
    });

    expect(result).toEqual({
      locale: 'en',
      name: 'Doneness',
      description: null,
    });
    expect(groupFindUniqueMock).toHaveBeenCalledWith({
      where: { id: 'g-1' },
      select: { id: true, branchId: true },
    });
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(upsertMock).toHaveBeenCalledWith({
      where: {
        entityType_entityId_locale_fieldName: {
          entityType: TranslationEntityType.MODIFIER_GROUP,
          entityId: 'g-1',
          locale: 'en',
          fieldName: 'name',
        },
      },
      create: {
        entityType: TranslationEntityType.MODIFIER_GROUP,
        entityId: 'g-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Doneness',
      },
      update: { translatedValue: 'Doneness' },
    });
    expect(calls).toEqual(['lock', 'upsert', 'commit', 'invalidate']);
    expect(cacheSetMock).toHaveBeenCalledWith(
      'qr-menu-stamp:branch-1',
      expect.any(String),
      expect.any(Number),
    );
  });

  it('takes the advisory lock with the translation key before the upsert', async () => {
    groupFindUniqueMock.mockResolvedValue({ id: 'g-1', branchId: 'branch-1' });

    await service.executeForGroup(authUser, 'g-1', 'en-US', { name: 'X' });

    const [strings, key] = executeRawMock.mock.calls[0] as [string[], string];

    expect(strings.join('?')).toContain('pg_advisory_xact_lock');
    expect(key).toBe(
      `translation:${TranslationEntityType.MODIFIER_GROUP}:g-1:en`,
    );
  });

  it('upserts an option translation using the option group branch', async () => {
    optionFindUniqueMock.mockResolvedValue({
      id: 'o-1',
      modifierGroup: { branchId: 'branch-2' },
    });

    const result = await service.executeForOption(authUser, 'o-1', 'es_CL', {
      name: 'Jugoso',
    });

    expect(result.locale).toBe('es');
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-2', [
      Role.ADMIN,
    ]);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          entityType: TranslationEntityType.MODIFIER_OPTION,
          entityId: 'o-1',
          locale: 'es',
        }),
      }),
    );
    expect(cacheSetMock).toHaveBeenCalledWith(
      'qr-menu-stamp:branch-2',
      expect.any(String),
      expect.any(Number),
    );
  });

  it('is idempotent: two identical calls issue the same upsert', async () => {
    groupFindUniqueMock.mockResolvedValue({ id: 'g-1', branchId: 'branch-1' });

    await service.executeForGroup(authUser, 'g-1', 'en', { name: 'X' });
    await service.executeForGroup(authUser, 'g-1', 'en', { name: 'X' });

    expect(upsertMock).toHaveBeenCalledTimes(2);
    expect(upsertMock.mock.calls[0]).toEqual(upsertMock.mock.calls[1]);
  });

  it('returns 404 with a stable code before checking access', async () => {
    groupFindUniqueMock.mockResolvedValue(null);
    optionFindUniqueMock.mockResolvedValue(null);

    const group = await service
      .executeForGroup(authUser, 'g-x', 'en', { name: 'X' })
      .catch((error: unknown) => error);
    const option = await service
      .executeForOption(authUser, 'o-x', 'en', { name: 'X' })
      .catch((error: unknown) => error);

    expect(group).toBeInstanceOf(NotFoundException);
    expect((group as NotFoundException).getResponse()).toMatchObject({
      code: 'MODIFIER_GROUP_NOT_FOUND',
    });
    expect(option).toBeInstanceOf(NotFoundException);
    expect((option as NotFoundException).getResponse()).toMatchObject({
      code: 'MODIFIER_OPTION_NOT_FOUND',
    });
    expect(ensureAccessMock).not.toHaveBeenCalled();
  });

  it('does not write or invalidate when access is denied', async () => {
    groupFindUniqueMock.mockResolvedValue({ id: 'g-1', branchId: 'branch-1' });
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.executeForGroup(authUser, 'g-1', 'en', { name: 'X' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(cacheSetMock).not.toHaveBeenCalled();
  });

  it('rejects unsupported locales without touching the database', async () => {
    const failure = await service
      .executeForGroup(authUser, 'g-1', 'fr', { name: 'X' })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect((failure as BadRequestException).getResponse()).toMatchObject({
      code: 'TRANSLATION_LOCALE_UNSUPPORTED',
    });
    expect(groupFindUniqueMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
