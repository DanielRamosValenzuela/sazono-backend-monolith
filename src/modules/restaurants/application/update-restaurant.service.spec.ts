import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { UpdateRestaurantService } from './update-restaurant.service';

const storedRestaurant = {
  name: 'N',
  legalName: null,
  taxId: null,
  contactPhone: null,
  businessActivity: null,
  legalAddress: null,
  legalCommune: null,
  legalCity: null,
  economicActivityCode: null,
  slug: 's',
  branchQuota: 1,
  defaultLanguage: 'es',
  timezone: 'America/Santiago',
  currency: 'CLP',
  country: 'CL',
  status: 'ACTIVE',
};

describe('UpdateRestaurantService', () => {
  const platformAdminId = 'platform-1';
  const findUnique = jest.fn();
  const queryRaw = jest.fn().mockResolvedValue([]);
  const branchCount = jest.fn().mockResolvedValue(0);
  const update = jest.fn();
  const recordMock = jest.fn().mockResolvedValue(undefined);
  const invalidateRestaurant = jest.fn().mockResolvedValue(undefined);
  const prismaClient = {
    restaurant: { findUnique, update },
    branch: { count: branchCount },
    $queryRaw: queryRaw,
  };
  const transaction = jest.fn((callback: (tx: unknown) => unknown) =>
    callback(prismaClient),
  );
  const service = new UpdateRestaurantService(
    { ...prismaClient, $transaction: transaction } as unknown as PrismaService,
    { invalidateRestaurant } as unknown as BranchTimezoneService,
    { record: recordMock } as unknown as AuditService,
  );

  const run = (dto: Parameters<UpdateRestaurantService['execute']>[1]) =>
    service.execute('r1', dto, platformAdminId);

  beforeEach(() => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue(storedRestaurant);
    update.mockResolvedValue({
      id: 'r1',
      name: 'N',
      legalName: null,
      contactPhone: null,
      slug: 's',
      branchQuota: 1,
      status: 'ACTIVE',
      currency: 'CLP',
      timezone: 'America/Santiago',
      defaultLanguage: 'es',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      _count: { branches: 0, staffUsers: 0 },
    });
  });

  describe('tax data', () => {
    it('normalises the RUT and trims the other tax fields', async () => {
      await run({
        taxId: '123456785',
        businessActivity: '  Restaurantes ',
        legalAddress: 'Calle 1',
      });

      expect(update.mock.calls[0][0].data).toEqual({
        taxId: '12.345.678-5',
        businessActivity: 'Restaurantes',
        legalAddress: 'Calle 1',
      });
    });

    it('clears the values with null', async () => {
      await run({ taxId: null, legalAddress: '' });

      expect(update.mock.calls[0][0].data).toEqual({
        taxId: null,
        legalAddress: null,
      });
    });

    it('keeps an unchanged stored RUT even if it is invalid', async () => {
      findUnique.mockResolvedValue({
        ...storedRestaurant,
        taxId: '12.345.678-9',
      });

      await run({ name: 'N2', taxId: '12.345.678-9' });

      expect(update).toHaveBeenCalled();
    });

    it('rejects moving a foreign tax id to Chile', async () => {
      findUnique.mockResolvedValue({
        ...storedRestaurant,
        country: 'AR',
        taxId: '30-71234567-8',
      });

      await expect(run({ country: 'CL' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('rejects an invalid RUT', async () => {
      await expect(run({ taxId: '12.345.678-9' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(update).not.toHaveBeenCalled();
      expect(recordMock).not.toHaveBeenCalled();
    });
  });

  describe('contact phone', () => {
    it.each([
      ['+56 9 1234 5678', '+56912345678'],
      ['9 1234-5678', '+56912345678'],
      ['(2) 2345 6789', '+56223456789'],
      ['+1 (415) 555-0132', '+14155550132'],
    ])('stores %s as %s and audits it', async (input, canonical) => {
      await run({ contactPhone: input });

      expect(update.mock.calls[0][0].data).toEqual({ contactPhone: canonical });
      expect(
        (recordMock.mock.calls[0] as [unknown, Record<string, unknown>])[1],
      ).toMatchObject({
        before: { contactPhone: null },
        after: { contactPhone: canonical },
      });
    });

    it.each([null, '', '   '])('clears the phone with %j', async (value) => {
      findUnique.mockResolvedValue({
        ...storedRestaurant,
        contactPhone: '+56912345678',
      });

      await run({ contactPhone: value });

      expect(update.mock.calls[0][0].data).toEqual({ contactPhone: null });
      expect(
        (recordMock.mock.calls[0] as [unknown, Record<string, unknown>])[1],
      ).toMatchObject({
        before: { contactPhone: '+56912345678' },
        after: { contactPhone: null },
      });
    });

    it('writes no audit row when the canonical phone did not change', async () => {
      findUnique.mockResolvedValue({
        ...storedRestaurant,
        contactPhone: '+56912345678',
      });

      await run({ contactPhone: '9 1234 5678' });

      expect(update).toHaveBeenCalledTimes(1);
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('does not touch the phone when it is not sent, and returns it', async () => {
      update.mockResolvedValue({
        id: 'r1',
        name: 'Nuevo',
        legalName: null,
        contactPhone: '+56912345678',
        slug: 's',
        branchQuota: 1,
        status: 'ACTIVE',
        currency: 'CLP',
        timezone: 'America/Santiago',
        defaultLanguage: 'es',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        _count: { branches: 0, staffUsers: 0 },
      });

      const result = await run({ name: 'Nuevo' });

      expect(update.mock.calls[0][0].data).toEqual({ name: 'Nuevo' });
      expect(result.contactPhone).toBe('+56912345678');
    });
  });

  it('drops the cached branch time zones only when the time zone changes', async () => {
    await run({ name: 'Nuevo' });

    expect(invalidateRestaurant).not.toHaveBeenCalled();

    await run({ timezone: 'America/Punta_Arenas' });

    expect(invalidateRestaurant).toHaveBeenCalledWith('r1');
  });

  describe('branch quota', () => {
    it('rejects a quota below the number of existing branches with a stable code and no audit', async () => {
      branchCount.mockResolvedValueOnce(3);

      const error = await run({ branchQuota: 2 }).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toEqual(
        expect.objectContaining({
          code: 'BRANCH_QUOTA_BELOW_COUNT',
          branchCount: 3,
        }),
      );
      expect(update).not.toHaveBeenCalled();
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('counts branches under the restaurant row lock before reading, inactive ones included, and accepts a quota equal to the count', async () => {
      branchCount.mockResolvedValueOnce(2);

      await run({ branchQuota: 2 });

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(String(queryRaw.mock.calls[0][0].sql)).toContain(
        'FOR NO KEY UPDATE',
      );
      expect(branchCount).toHaveBeenCalledWith({
        where: { restaurantId: 'r1' },
      });
      expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        findUnique.mock.invocationCallOrder[0],
      );
      expect(update.mock.calls[0][0].data).toEqual({ branchQuota: 2 });
    });

    it('does not take the quota lock when the quota is not part of the change', async () => {
      await run({ name: 'Nuevo' });

      expect(queryRaw).not.toHaveBeenCalled();
      expect(branchCount).not.toHaveBeenCalled();
    });
  });

  describe('RESTAURANT_UPDATED audit', () => {
    it('records a platform status change with the platform actor and only the changed keys', async () => {
      await run({ status: 'INACTIVE' });

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(recordMock).toHaveBeenCalledTimes(1);
      const [client, input] = recordMock.mock.calls[0] as [unknown, unknown];
      expect(client).toBe(prismaClient);
      expect(input).toEqual({
        restaurantId: 'r1',
        branchId: null,
        actorStaffUserId: null,
        actorPlatformAdminId: platformAdminId,
        actorRole: null,
        action: 'RESTAURANT_UPDATED',
        entityType: 'Restaurant',
        entityId: 'r1',
        before: { status: 'ACTIVE' },
        after: { status: 'INACTIVE' },
      });
    });

    it('records several changed fields and skips the ones that kept their value', async () => {
      await run({
        name: 'N',
        legalName: 'Razon Social SpA',
        branchQuota: 3,
        taxId: '123456785',
      });

      expect(
        (recordMock.mock.calls[0] as [unknown, Record<string, unknown>])[1],
      ).toMatchObject({
        before: { legalName: null, branchQuota: 1, taxId: null },
        after: {
          legalName: 'Razon Social SpA',
          branchQuota: 3,
          taxId: '12.345.678-5',
        },
      });
    });

    it('writes no row when no value really changed', async () => {
      await run({ name: 'N', currency: 'CLP', status: 'ACTIVE' });

      expect(update).toHaveBeenCalledTimes(1);
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('answers 404 without writing or auditing when the restaurant does not exist', async () => {
      findUnique.mockResolvedValue(null);

      await expect(run({ name: 'Otro' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(update).not.toHaveBeenCalled();
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('rejects the update when the audit write fails', async () => {
      recordMock.mockRejectedValueOnce(new Error('audit down'));

      await expect(run({ name: 'Otro' })).rejects.toThrow('audit down');
      expect(invalidateRestaurant).not.toHaveBeenCalled();
    });

    it('keeps answering 409 for a repeated slug and does not audit it', async () => {
      update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(run({ slug: 'taken' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('requires at least one field', async () => {
      await expect(run({})).rejects.toBeInstanceOf(BadRequestException);
      expect(transaction).not.toHaveBeenCalled();
    });
  });
});
