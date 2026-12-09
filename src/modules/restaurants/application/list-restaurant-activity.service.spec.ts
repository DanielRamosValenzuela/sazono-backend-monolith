import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListRestaurantActivityService } from './list-restaurant-activity.service';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const ADMIN_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

describe('ListRestaurantActivityService', () => {
  const restaurantFindUnique = jest.fn();
  const auditFindMany = jest.fn();
  const adminFindMany = jest.fn();
  const service = new ListRestaurantActivityService({
    restaurant: { findUnique: restaurantFindUnique },
    auditLog: { findMany: auditFindMany },
    platformAdmin: { findMany: adminFindMany },
  } as unknown as PrismaService);

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'audit-1',
    createdAt: new Date('2026-12-08T15:00:00.000Z'),
    actorPlatformAdminId: ADMIN_ID,
    before: { status: 'ACTIVE' },
    after: { status: 'INACTIVE' },
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    restaurantFindUnique.mockResolvedValue({ id: RESTAURANT_ID });
    auditFindMany.mockResolvedValue([]);
    adminFindMany.mockResolvedValue([{ id: ADMIN_ID, firstName: 'Camila' }]);
  });

  it('answers 404 RESTAURANT_NOT_FOUND for an unknown restaurant', async () => {
    restaurantFindUnique.mockResolvedValue(null);

    const error: unknown = await service
      .execute(RESTAURANT_ID, {})
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: 'RESTAURANT_NOT_FOUND',
    });
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it('reads only RESTAURANT_UPDATED rows of the restaurant, newest first, 10 by default', async () => {
    await service.execute(RESTAURANT_ID, {});

    expect(auditFindMany).toHaveBeenCalledWith({
      where: {
        restaurantId: RESTAURANT_ID,
        entityType: 'Restaurant',
        action: 'RESTAURANT_UPDATED',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
      select: {
        id: true,
        createdAt: true,
        actorPlatformAdminId: true,
        before: true,
        after: true,
      },
    });
  });

  it('honours the requested limit', async () => {
    await service.execute(RESTAURANT_ID, { limit: 25 });

    expect(auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 25 }),
    );
  });

  it('returns the date, the operator first name and the changed fields with before and after', async () => {
    auditFindMany.mockResolvedValue([
      row({
        before: { status: 'ACTIVE', branchQuota: 1 },
        after: { status: 'INACTIVE', branchQuota: 3 },
      }),
    ]);

    const result = await service.execute(RESTAURANT_ID, {});

    expect(adminFindMany).toHaveBeenCalledWith({
      where: { id: { in: [ADMIN_ID] } },
      select: { id: true, firstName: true },
    });
    expect(result).toEqual({
      items: [
        {
          id: 'audit-1',
          createdAt: '2026-12-08T15:00:00.000Z',
          operatorFirstName: 'Camila',
          changes: [
            { field: 'status', before: 'ACTIVE', after: 'INACTIVE' },
            { field: 'branchQuota', before: 1, after: 3 },
          ],
        },
      ],
    });
  });

  it('exposes neither the operator id nor the last name', async () => {
    auditFindMany.mockResolvedValue([row()]);
    adminFindMany.mockResolvedValue([
      { id: ADMIN_ID, firstName: 'Camila', lastName: 'Rojas' },
    ]);

    const serialized = JSON.stringify(await service.execute(RESTAURANT_ID, {}));

    expect(serialized).not.toContain(ADMIN_ID);
    expect(serialized).not.toContain('Rojas');
    expect(serialized).not.toContain('actorPlatformAdminId');
  });

  it('keeps a null operator when the actor is unknown or was removed, and skips the lookup without actors', async () => {
    auditFindMany.mockResolvedValue([
      row({ id: 'a', actorPlatformAdminId: null }),
      row({ id: 'b', actorPlatformAdminId: 'borrado' }),
    ]);

    const result = await service.execute(RESTAURANT_ID, {});

    expect(result.items.map((item) => item.operatorFirstName)).toEqual([
      null,
      null,
    ]);

    adminFindMany.mockClear();
    auditFindMany.mockResolvedValue([row({ actorPlatformAdminId: null })]);
    await service.execute(RESTAURANT_ID, {});

    expect(adminFindMany).not.toHaveBeenCalled();
  });

  it('shows a null before value for fields that were not recorded before', async () => {
    auditFindMany.mockResolvedValue([
      row({ before: {}, after: { name: 'Casa Sur' } }),
    ]);

    const result = await service.execute(RESTAURANT_ID, {});

    expect(result.items[0].changes).toEqual([
      { field: 'name', before: null, after: 'Casa Sur' },
    ]);
  });

  it('drops fields outside the audited restaurant fields and non scalar values', async () => {
    auditFindMany.mockResolvedValue([
      row({
        before: { status: 'ACTIVE', secretNote: 'x', name: { a: 1 } },
        after: {
          status: 'INACTIVE',
          secretNote: 'interno',
          name: { a: 2 },
          slug: ['a'],
        },
      }),
    ]);

    const result = await service.execute(RESTAURANT_ID, {});

    expect(result.items[0].changes).toEqual([
      { field: 'status', before: 'ACTIVE', after: 'INACTIVE' },
    ]);
  });

  it('survives rows without before or after payloads', async () => {
    auditFindMany.mockResolvedValue([
      row({ before: null, after: null }),
      row({ id: 'b', before: null, after: ['x'] }),
    ]);

    const result = await service.execute(RESTAURANT_ID, {});

    expect(result.items.map((item) => item.changes)).toEqual([[], []]);
  });
});
