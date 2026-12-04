import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { CacheStore } from '../../../common/cache/cache-store';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { UpdateModifierOptionService } from './update-modifier-option.service';

describe('UpdateModifierOptionService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const findUniqueMock = jest.fn();
  const updateMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const recordMock = jest.fn();
  const cacheSetMock = jest.fn();
  const transactionMock = jest.fn();
  const tx = { modifierOption: { update: updateMock } };
  const prisma = {
    modifierOption: { findUnique: findUniqueMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const service = new UpdateModifierOptionService(
    prisma,
    branchAccessService,
    { record: recordMock } as unknown as AuditService,
    { set: cacheSetMock } as unknown as CacheStore,
  );

  const storedOption = {
    id: 'option-1',
    modifierGroupId: 'group-1',
    name: 'Papas',
    priceDelta: new Prisma.Decimal('1000.00'),
    isAvailable: true,
    sortOrder: 0,
    imagePath: null,
    modifierGroup: { id: 'group-1', branchId: 'branch-1' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
    });
    recordMock.mockResolvedValue(undefined);
    cacheSetMock.mockResolvedValue(undefined);
    transactionMock.mockImplementation(
      (callback: (client: unknown) => unknown) => callback(tx),
    );
    findUniqueMock.mockResolvedValue(storedOption);
    updateMock.mockImplementation(({ data }: { data: object }) => ({
      ...storedOption,
      ...data,
    }));
  });

  it('rejects an unknown option', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing', { name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('keeps the ADMIN-only branch check', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'option-1', { priceDelta: '1500' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining(['ADMIN']),
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('patches only the fields that were sent', async () => {
    await service.execute(authUser, 'option-1', {
      name: ' Papas rústicas ',
      priceDelta: '1500',
    });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { name: 'Papas rústicas', priceDelta: '1500' },
    });
  });

  it('switches an option off and on without touching the rest', async () => {
    await service.execute(authUser, 'option-1', { isAvailable: false });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { isAvailable: false },
    });
  });
  it('audits a price change with strings and invalidates the QR menu once after the commit', async () => {
    await service.execute(authUser, 'option-1', { priceDelta: '1500' });

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledWith(tx, {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: 'ADMIN',
      action: 'MODIFIER_OPTION_UPDATED',
      entityType: 'MODIFIER_OPTION',
      entityId: 'option-1',
      before: { priceDelta: '1000' },
      after: { priceDelta: '1500' },
    });
    expect(cacheSetMock).toHaveBeenCalledTimes(1);
    expect(cacheSetMock.mock.calls[0][0]).toBe('qr-menu-stamp:branch-1');
    expect(cacheSetMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      recordMock.mock.invocationCallOrder[0],
    );
  });

  it('records only the keys that changed across name, price, availability and order', async () => {
    await service.execute(authUser, 'option-1', {
      name: ' Papas rústicas ',
      priceDelta: '1000',
      isAvailable: false,
      sortOrder: 0,
    });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'option-1' },
      data: { name: 'Papas rústicas', isAvailable: false },
    });
    expect(recordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        before: { name: 'Papas', isAvailable: true },
        after: { name: 'Papas rústicas', isAvailable: false },
      }),
    );
  });

  it('treats 1000, 1000.00 and 1000.0 as the same price: no transaction, no audit and no cache write', async () => {
    for (const priceDelta of ['1000', '1000.00', '1000.0']) {
      const result = await service.execute(authUser, 'option-1', {
        priceDelta,
        name: 'Papas',
        isAvailable: true,
        sortOrder: 0,
      });

      expect(result.name).toBe('Papas');
    }

    expect(transactionMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
    expect(cacheSetMock).not.toHaveBeenCalled();
  });

  it('does not touch the QR cache when the transaction rejects', async () => {
    recordMock.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      service.execute(authUser, 'option-1', { sortOrder: 3 }),
    ).rejects.toThrow('audit down');
    expect(cacheSetMock).not.toHaveBeenCalled();
  });

  it('writes nothing for an unknown option or a non-admin', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(
      service.execute(authUser, 'missing', { sortOrder: 3 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    findUniqueMock.mockResolvedValue(storedOption);
    ensureAccessMock.mockRejectedValue(new ForbiddenException());
    await expect(
      service.execute(authUser, 'option-1', { sortOrder: 3 }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(transactionMock).not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
    expect(cacheSetMock).not.toHaveBeenCalled();
  });
});
