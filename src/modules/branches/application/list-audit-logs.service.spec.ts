import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListAuditLogsQueryDto } from '../presentation/http/dto/audit-logs.dto';
import { ListAuditLogsService } from './list-audit-logs.service';

describe('ListAuditLogsService', () => {
  const ensureAccessMock = jest.fn();
  const getStaffContextMock = jest.fn();
  const auditLogFindManyMock = jest.fn();
  const staffUserFindManyMock = jest.fn();
  const billFindManyMock = jest.fn();
  const platformAdminFindManyMock = jest.fn();
  const findTimezoneMock = jest.fn();
  const service = new ListAuditLogsService(
    {
      auditLog: { findMany: auditLogFindManyMock },
      staffUser: { findMany: staffUserFindManyMock },
      bill: { findMany: billFindManyMock },
      platformAdmin: { findMany: platformAdminFindManyMock },
    } as unknown as PrismaService,
    {
      ensureAccess: ensureAccessMock,
      getStaffContext: getStaffContextMock,
    } as unknown as BranchAccessService,
    { find: findTimezoneMock } as unknown as BranchTimezoneService,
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
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      isRestaurantOwner: true,
    });
    billFindManyMock.mockResolvedValue([]);
    staffUserFindManyMock.mockResolvedValue([
      { id: 'staff-1', firstName: 'Ana', lastName: 'Diaz' },
    ]);
    findTimezoneMock.mockResolvedValue('America/Santiago');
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

  describe('date-only bounds', () => {
    const createdAtOf = () =>
      (
        auditLogFindManyMock.mock.calls[0] as [
          { where: { createdAt: { gte?: Date; lte?: Date } } },
        ]
      )[0].where.createdAt;

    beforeEach(() => auditLogFindManyMock.mockResolvedValue([]));

    it('reads from and to as whole calendar days in the branch time zone', async () => {
      await service.execute(authUser, branchId, {
        from: '2026-12-03',
        to: '2026-12-03',
      });

      expect(findTimezoneMock).toHaveBeenCalledWith(branchId);
      expect(createdAtOf()).toEqual({
        gte: new Date('2026-12-03T03:00:00.000Z'),
        lte: new Date('2026-12-04T02:59:59.999Z'),
      });
    });

    it('follows the daylight saving offset of the branch time zone', async () => {
      await service.execute(authUser, branchId, {
        from: '2026-06-15',
        to: '2026-06-15',
      });

      expect(createdAtOf()).toEqual({
        gte: new Date('2026-06-15T04:00:00.000Z'),
        lte: new Date('2026-06-16T03:59:59.999Z'),
      });
    });

    it('still accepts instants and mixes both forms', async () => {
      await service.execute(authUser, branchId, {
        from: '2026-12-03',
        to: '2026-12-05T10:00:00.000Z',
      });

      expect(createdAtOf()).toEqual({
        gte: new Date('2026-12-03T03:00:00.000Z'),
        lte: new Date('2026-12-05T10:00:00.000Z'),
      });
    });

    it('does not look up the time zone when only instants are sent', async () => {
      await service.execute(authUser, branchId, {
        from: '2026-12-03T00:00:00.000Z',
      });

      expect(findTimezoneMock).not.toHaveBeenCalled();
    });

    it('rejects a date that does not exist', async () => {
      await expect(
        service.execute(authUser, branchId, { from: '2026-02-30' }),
      ).rejects.toMatchObject({
        response: { code: 'AUDIT_DATE_INVALID' },
      });
      expect(auditLogFindManyMock).not.toHaveBeenCalled();
    });

    it.each(['2026-W10', '2026-060', '20261204'])(
      'rejects the ISO form %s that is not a real instant instead of failing with a 500',
      async (value) => {
        await expect(
          service.execute(authUser, branchId, { from: value }),
        ).rejects.toMatchObject({
          response: { code: 'AUDIT_DATE_INVALID' },
        });
        await expect(
          service.execute(authUser, branchId, { to: value }),
        ).rejects.toMatchObject({
          response: { code: 'AUDIT_DATE_INVALID' },
        });
        expect(auditLogFindManyMock).not.toHaveBeenCalled();
      },
    );

    it('rejects a start after the end without querying', async () => {
      await expect(
        service.execute(authUser, branchId, {
          from: '2026-12-04',
          to: '2026-12-01',
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'AUDIT_RANGE_INVALID',
          message: 'La fecha inicial no puede ser posterior a la final.',
        },
      });
      await expect(
        service.execute(authUser, branchId, {
          from: '2026-12-04T10:00:00.000Z',
          to: '2026-12-04T09:00:00.000Z',
        }),
      ).rejects.toMatchObject({ response: { code: 'AUDIT_RANGE_INVALID' } });
      expect(auditLogFindManyMock).not.toHaveBeenCalled();
    });

    it('accepts the same instant as both bounds', async () => {
      await service.execute(authUser, branchId, {
        from: '2026-12-04T10:00:00.000Z',
        to: '2026-12-04T10:00:00.000Z',
      });

      expect(auditLogFindManyMock).toHaveBeenCalledTimes(1);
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
      actorKind: 'STAFF',
      reason: 'Cliente se fue',
      before: { status: 'ROUTED' },
      after: { status: 'CANCELLED' },
      bill: null,
    });
    expect(result.items[1].actorName).toBeNull();
    expect(result.items[1].actorKind).toBe('SYSTEM');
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
    ).rejects.toMatchObject({ response: { code: 'AUDIT_CURSOR_INVALID' } });

    const forged = Buffer.from('2026-12-01T00:00:00.000Z|abc').toString(
      'base64url',
    );
    await expect(
      service.execute(authUser, branchId, { cursor: forged }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(auditLogFindManyMock).not.toHaveBeenCalled();
  });

  describe('row scope', () => {
    const andOf = () =>
      (
        auditLogFindManyMock.mock.calls[0] as [
          { where: { AND: unknown[]; restaurantId: string } },
        ]
      )[0].where;

    beforeEach(() => auditLogFindManyMock.mockResolvedValue([]));

    it('lets the restaurant owner read the restaurant-level rows', async () => {
      await service.execute(authUser, branchId, {});

      expect(andOf().AND[0]).toEqual({
        OR: [{ branchId }, { branchId: null }],
      });
      expect(getStaffContextMock).toHaveBeenCalledTimes(1);
    });

    it('limits an admin of one branch to the branch rows and the rows they wrote', async () => {
      getStaffContextMock.mockResolvedValue({
        staffUserId: 'staff-1',
        restaurantId: 'restaurant-1',
        isRestaurantOwner: false,
      });

      await service.execute(authUser, branchId, {});

      expect(andOf().AND[0]).toEqual({
        OR: [{ branchId }, { branchId: null, actorStaffUserId: 'staff-1' }],
      });
    });

    it('always uses the restaurant of the session', async () => {
      await service.execute(authUser, branchId, {});

      expect(andOf().restaurantId).toBe('restaurant-1');
    });
  });

  describe('source filter', () => {
    beforeEach(() => auditLogFindManyMock.mockResolvedValue([]));

    it.each([
      ['STAFF', { actorStaffUserId: { not: null } }],
      ['PLATFORM', { actorPlatformAdminId: { not: null } }],
      ['SYSTEM', { actorStaffUserId: null, actorPlatformAdminId: null }],
    ] as const)('adds the %s clause', async (source, clause) => {
      await service.execute(authUser, branchId, { source });

      const where = (
        auditLogFindManyMock.mock.calls[0] as [{ where: { AND: unknown[] } }]
      )[0].where;
      expect(where.AND).toEqual([
        { OR: [{ branchId }, { branchId: null }] },
        clause,
      ]);
    });

    it('rejects an unknown source in the DTO validation', async () => {
      const dto = plainToInstance(ListAuditLogsQueryDto, { source: 'FOO' });

      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      expect(errors.map((error) => error.property)).toEqual(['source']);
      expect(
        await validate(
          plainToInstance(ListAuditLogsQueryDto, { source: 'SYSTEM' }),
        ),
      ).toHaveLength(0);
    });
  });

  describe('row mapping', () => {
    const customRow = (overrides: Record<string, unknown>) => ({
      ...row(1),
      ...overrides,
    });

    it('redacts secrets in before, after and reason and never leaks ip or user agent', async () => {
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          before: { password: 'x', nested: { token: 'y' } },
          after: { list: [{ pin: '1234', ok: 1 }] },
          reason: 'r'.repeat(1500),
        }),
      ]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item.before).toEqual({
        password: '[oculto]',
        nested: { token: '[oculto]' },
      });
      expect(item.after).toEqual({ list: [{ pin: '[oculto]', ok: 1 }] });
      expect(item.reason).toHaveLength(1000);
      expect(JSON.stringify(item)).not.toContain('10.0.0.1');
      expect(JSON.stringify(item)).not.toContain('jest');
    });

    it('shows platform rows without operator identity, reason or internal notes', async () => {
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          actorRole: Role.ADMIN,
          action: 'PLATFORM_STATEMENT_STATUS_CHANGED',
          reason: 'Nota interna: cliente moroso',
          before: { status: 'OPEN', notes: 'privado' },
          after: {
            status: 'PAID',
            notes: 'privado',
            platformFeeReason: 'privado',
            period: '2026-11',
            feeAmount: '1200',
          },
        }),
      ]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item).toMatchObject({
        actorKind: 'PLATFORM',
        actorStaffUserId: null,
        actorName: null,
        actorRole: null,
        reason: null,
        before: { status: 'OPEN' },
        after: { status: 'PAID', period: '2026-11', feeAmount: '1200' },
      });
      expect(JSON.stringify(item)).not.toContain('privado');
      expect(JSON.stringify(item)).not.toContain('platform-1');
      expect(staffUserFindManyMock).not.toHaveBeenCalled();
    });

    it('shows support session rows to the owner with the operator first name and the reason, as PLATFORM', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        { id: 'platform-1', firstName: 'Camila' },
      ]);
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          actorRole: null,
          branchId: null,
          action: 'SUPPORT_SESSION_STARTED',
          entityType: 'SupportSession',
          entityId: 'session-1',
          reason: 'Cliente reporta caja descuadrada',
          before: null,
          after: { sessionId: 'session-1', notes: 'privado' },
        }),
        customRow({
          id: '00000000-0000-4000-8000-000000000002',
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          actorRole: null,
          action: 'PLATFORM_STATEMENT_STATUS_CHANGED',
          reason: 'Nota interna',
        }),
      ]);

      const [support, other] = (await service.execute(authUser, branchId, {}))
        .items;

      expect(support).toMatchObject({
        actorKind: 'PLATFORM',
        actorStaffUserId: null,
        actorName: 'Camila',
        actorRole: null,
        reason: 'Cliente reporta caja descuadrada',
        entityType: 'SupportSession',
        after: { sessionId: 'session-1' },
      });
      expect(JSON.stringify(support)).not.toContain('platform-1');
      expect(JSON.stringify(support)).not.toContain('privado');
      expect(other).toMatchObject({
        actorKind: 'PLATFORM',
        actorName: null,
        reason: null,
      });
      expect(platformAdminFindManyMock).toHaveBeenCalledTimes(1);
      expect(platformAdminFindManyMock).toHaveBeenCalledWith({
        where: { id: { in: ['platform-1'] } },
        select: { id: true, firstName: true },
      });
    });

    it('shows the platform staff password reset row to the owner with the operator first name and the reason', async () => {
      platformAdminFindManyMock.mockResolvedValue([
        { id: 'platform-1', firstName: 'Camila' },
      ]);
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          actorRole: null,
          branchId: null,
          action: 'PLATFORM_STAFF_PASSWORD_RESET',
          entityType: 'StaffUser',
          entityId: 'staff-1',
          reason: 'Admin sin acceso a su correo; verificado por videollamada',
          before: null,
          after: { method: 'TEMPORARY_PASSWORD' },
        }),
      ]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item).toMatchObject({
        actorKind: 'PLATFORM',
        actorStaffUserId: null,
        actorName: 'Camila',
        actorRole: null,
        reason: 'Admin sin acceso a su correo; verificado por videollamada',
        entityType: 'StaffUser',
        after: { method: 'TEMPORARY_PASSWORD' },
      });
      expect(JSON.stringify(item)).not.toContain('platform-1');
    });

    it('never queries platform admins when the page has no support session rows', async () => {
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-1',
          action: 'PLATFORM_STATEMENT_STATUS_CHANGED',
        }),
      ]);

      await service.execute(authUser, branchId, {});

      expect(platformAdminFindManyMock).not.toHaveBeenCalled();
    });

    it('keeps the operator name null when the platform admin no longer exists', async () => {
      platformAdminFindManyMock.mockResolvedValue([]);
      auditLogFindManyMock.mockResolvedValue([
        customRow({
          actorStaffUserId: null,
          actorPlatformAdminId: 'platform-9',
          action: 'SUPPORT_SESSION_ENDED',
          reason: 'Cliente reporta caja descuadrada',
        }),
      ]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item.actorName).toBeNull();
      expect(item.reason).toBe('Cliente reporta caja descuadrada');
    });

    it('marks rows without actors as SYSTEM and unknown staff actors with a null name', async () => {
      auditLogFindManyMock.mockResolvedValue([
        customRow({ actorStaffUserId: null, actorRole: null }),
        customRow({
          id: '00000000-0000-4000-8000-000000000002',
          actorStaffUserId: 'ghost',
        }),
      ]);

      const items = (await service.execute(authUser, branchId, {})).items;

      expect(items[0]).toMatchObject({
        actorKind: 'SYSTEM',
        actorStaffUserId: null,
        actorName: null,
        actorRole: null,
      });
      expect(items[1]).toMatchObject({
        actorKind: 'STAFF',
        actorStaffUserId: 'ghost',
        actorName: null,
      });
    });

    it('keeps null before and after as null', async () => {
      auditLogFindManyMock.mockResolvedValue([
        customRow({ before: null, after: null, reason: null }),
      ]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item).toMatchObject({ before: null, after: null, reason: null });
    });
  });

  describe('bill labels', () => {
    const billA = '11111111-1111-4111-8111-111111111111';
    const billB = '22222222-2222-4222-8222-222222222222';
    const billC = '33333333-3333-4333-8333-333333333333';
    const withBill = (index: number, extra: Record<string, unknown>) => ({
      ...row(index),
      ...extra,
    });

    it('resolves the bill from before, after and Bill entities with one query scoped to the branch', async () => {
      auditLogFindManyMock.mockResolvedValue([
        withBill(1, { before: { billId: billA }, after: null }),
        withBill(2, { before: null, after: { billId: billB } }),
        withBill(3, {
          entityType: 'Bill',
          entityId: billC,
          before: null,
          after: { status: 'ABANDONED' },
        }),
        withBill(4, { before: { billId: billA }, after: null }),
      ]);
      billFindManyMock.mockResolvedValue([
        {
          id: billA,
          number: 515,
          tableSession: {
            isCounter: false,
            ticketNumber: null,
            table: { name: 'Mesa 4' },
          },
        },
        {
          id: billB,
          number: 12,
          tableSession: {
            isCounter: true,
            ticketNumber: 12,
            table: { name: 'Mostrador' },
          },
        },
        {
          id: billC,
          number: null,
          tableSession: { isCounter: false, ticketNumber: null, table: null },
        },
      ]);

      const items = (await service.execute(authUser, branchId, {})).items;

      expect(billFindManyMock).toHaveBeenCalledTimes(1);
      const args = (
        billFindManyMock.mock.calls[0] as [
          { where: { id: { in: string[] }; branchId: string } },
        ]
      )[0];
      expect(args.where).toEqual({
        id: { in: [billA, billB, billC] },
        branchId,
      });
      expect(args).toMatchObject({ relationLoadStrategy: 'join' });
      expect(items[0].bill).toEqual({
        number: 515,
        tableName: 'Mesa 4',
        isCounter: false,
        ticketNumber: null,
      });
      expect(items[1].bill).toEqual({
        number: 12,
        tableName: null,
        isCounter: true,
        ticketNumber: 12,
      });
      expect(items[2].bill).toEqual({
        number: null,
        tableName: null,
        isCounter: false,
        ticketNumber: null,
      });
      expect(items[3].bill).toEqual(items[0].bill);
    });

    it('returns null for a bill of another branch', async () => {
      auditLogFindManyMock.mockResolvedValue([
        withBill(1, { before: { billId: billA } }),
      ]);
      billFindManyMock.mockResolvedValue([]);

      const [item] = (await service.execute(authUser, branchId, {})).items;

      expect(item.bill).toBeNull();
    });

    it('does not query bills when the page references none', async () => {
      auditLogFindManyMock.mockResolvedValue([row(1), row(2)]);

      await service.execute(authUser, branchId, {});

      expect(billFindManyMock).not.toHaveBeenCalled();
    });

    it('ignores ids that are not UUIDs and payloads that are not objects', async () => {
      auditLogFindManyMock.mockResolvedValue([
        withBill(1, { before: { billId: 'bill-1' }, after: { billId: 42 } }),
        withBill(2, { before: [{ billId: billA }], after: 'texto' }),
        withBill(3, { entityType: 'Bill', entityId: 'not-a-uuid' }),
        withBill(4, { before: null, after: null }),
      ]);

      const items = (await service.execute(authUser, branchId, {})).items;

      expect(billFindManyMock).not.toHaveBeenCalled();
      expect(items.map((item) => item.bill)).toEqual([null, null, null, null]);
    });

    it('runs at most the log, staff and bill queries for a page', async () => {
      auditLogFindManyMock.mockResolvedValue(
        Array.from({ length: 30 }, (_, index) =>
          withBill(index + 1, {
            id: `00000000-0000-4000-8000-0000000000${String(index + 10)}`,
            before: { billId: billA },
          }),
        ),
      );
      billFindManyMock.mockResolvedValue([]);

      await service.execute(authUser, branchId, { limit: 30 });

      expect(auditLogFindManyMock).toHaveBeenCalledTimes(1);
      expect(staffUserFindManyMock).toHaveBeenCalledTimes(1);
      expect(billFindManyMock).toHaveBeenCalledTimes(1);
    });
  });
});
