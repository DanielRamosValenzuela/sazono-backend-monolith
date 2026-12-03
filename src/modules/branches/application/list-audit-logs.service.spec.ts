import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListAuditLogsService } from './list-audit-logs.service';

describe('ListAuditLogsService', () => {
  const ensureAccessMock = jest.fn();
  const auditLogFindManyMock = jest.fn();
  const staffUserFindManyMock = jest.fn();
  const service = new ListAuditLogsService(
    {
      auditLog: { findMany: auditLogFindManyMock },
      staffUser: { findMany: staffUserFindManyMock },
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
  );
  const authUser = {} as JwtPayload;
  const branchId = 'branch-1';

  const row = (index: number, actorStaffUserId: string | null = 'staff-1') => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    restaurantId: 'restaurant-1',
    branchId,
    actorStaffUserId,
    actorPlatformAdminId: null,
    actorRole: Role.ADMIN,
    action: 'ORDER_CANCELLED',
    entityType: 'Order',
    entityId: `order-${index}`,
    before: { status: 'ROUTED' },
    after: { status: 'CANCELLED' },
    reason: 'Cliente se fue',
    ip: '10.0.0.1',
    userAgent: 'jest',
    createdAt: new Date(Date.UTC(2026, 10, 30, 12, 0, 60 - index)),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId,
      roles: [Role.ADMIN],
    });
    staffUserFindManyMock.mockResolvedValue([
      { id: 'staff-1', firstName: 'Ana', lastName: 'Diaz' },
    ]);
  });

  it('requires an ADMIN role on the branch', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, branchId, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, branchId, [
      Role.ADMIN,
    ]);
    expect(auditLogFindManyMock).not.toHaveBeenCalled();
  });

  it('scopes the query to the restaurant, the branch and branchless events', async () => {
    auditLogFindManyMock.mockResolvedValue([]);

    await service.execute(authUser, branchId, {
      action: 'ORDER_CANCELLED',
      entityType: 'Order',
      actorStaffUserId: 'staff-1',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.000Z',
      limit: 20,
    });

    expect(auditLogFindManyMock).toHaveBeenCalledWith({
      where: {
        restaurantId: 'restaurant-1',
        AND: [{ OR: [{ branchId }, { branchId: null }] }],
        createdAt: {
          gte: new Date('2026-11-01T00:00:00.000Z'),
          lte: new Date('2026-11-30T23:59:59.000Z'),
        },
        action: 'ORDER_CANCELLED',
        entityType: 'Order',
        actorStaffUserId: 'staff-1',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 21,
    });
  });

  it('maps rows with actor names and never exposes ip or user agent', async () => {
    auditLogFindManyMock.mockResolvedValue([row(1), row(2, null)]);

    const result = await service.execute(authUser, branchId, {});

    expect(result.nextCursor).toBeNull();
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toEqual({
      auditLogId: '00000000-0000-4000-8000-000000000001',
      createdAt: '2026-11-30T12:00:59.000Z',
      action: 'ORDER_CANCELLED',
      entityType: 'Order',
      entityId: 'order-1',
      actorStaffUserId: 'staff-1',
      actorName: 'Ana Diaz',
      actorRole: Role.ADMIN,
      reason: 'Cliente se fue',
      before: { status: 'ROUTED' },
      after: { status: 'CANCELLED' },
    });
    expect(result.items[1].actorName).toBeNull();
    expect(JSON.stringify(result)).not.toContain('10.0.0.1');
    expect(staffUserFindManyMock).toHaveBeenCalledTimes(1);
  });

  it('returns a cursor when there are more rows and continues after it', async () => {
    auditLogFindManyMock.mockResolvedValue([row(1), row(2), row(3)]);

    const first = await service.execute(authUser, branchId, { limit: 2 });

    expect(first.items.map((item) => item.auditLogId)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));

    auditLogFindManyMock.mockResolvedValue([row(3)]);
    await service.execute(authUser, branchId, {
      limit: 2,
      cursor: first.nextCursor as string,
    });

    expect(auditLogFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            { OR: [{ branchId }, { branchId: null }] },
            {
              OR: [
                { createdAt: { lt: row(2).createdAt } },
                {
                  createdAt: row(2).createdAt,
                  id: { lt: '00000000-0000-4000-8000-000000000002' },
                },
              ],
            },
          ],
        }) as unknown,
      }),
    );
  });

  it('rejects a malformed cursor', async () => {
    await expect(
      service.execute(authUser, branchId, { cursor: 'not-a-cursor' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const forged = Buffer.from('2026-12-01T00:00:00.000Z|abc').toString(
      'base64url',
    );
    await expect(
      service.execute(authUser, branchId, { cursor: forged }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(auditLogFindManyMock).not.toHaveBeenCalled();
  });
});
