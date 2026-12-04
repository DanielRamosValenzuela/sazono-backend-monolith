import { Logger } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { AuditService, auditActorKind } from './audit.service';

describe('AuditService', () => {
  const globalCreate = jest.fn();
  const prisma = {
    auditLog: { create: globalCreate },
  } as unknown as PrismaService;
  const service = new AuditService(prisma);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('writes every field with the client it receives', async () => {
    const txCreate = jest.fn().mockResolvedValue({});

    await service.record({ auditLog: { create: txCreate } } as never, {
      restaurantId: 'r1',
      branchId: 'b1',
      actorStaffUserId: 's1',
      actorRole: 'CASHIER',
      action: 'REFUND_SUCCEEDED',
      entityType: 'Refund',
      entityId: 'ref-1',
      before: { a: 1 },
      after: { b: 2 },
      reason: 'Plato frio',
      ip: '10.0.0.1',
      userAgent: 'jest',
    });

    expect(globalCreate).not.toHaveBeenCalled();
    expect(txCreate).toHaveBeenCalledWith({
      data: {
        restaurantId: 'r1',
        branchId: 'b1',
        actorStaffUserId: 's1',
        actorPlatformAdminId: null,
        actorRole: 'CASHIER',
        action: 'REFUND_SUCCEEDED',
        entityType: 'Refund',
        entityId: 'ref-1',
        before: { a: 1 },
        after: { b: 2 },
        reason: 'Plato frio',
        ip: '10.0.0.1',
        userAgent: 'jest',
      },
    });
  });

  it('uses the shared client when none is given and truncates ip and user agent', async () => {
    globalCreate.mockResolvedValue({});

    await service.record(null, {
      restaurantId: null,
      branchId: null,
      actorStaffUserId: null,
      actorRole: null,
      action: 'X',
      entityType: 'Payment',
      entityId: 'p1',
      ip: 'x'.repeat(500),
      userAgent: 'y'.repeat(500),
    });

    const data = (
      globalCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(data.ip).toHaveLength(200);
    expect(data.userAgent).toHaveLength(300);
    expect(data.reason).toBeNull();
  });
  const baseInput = {
    restaurantId: 'r1',
    branchId: 'b1',
    actorStaffUserId: 's1',
    actorRole: 'ADMIN' as const,
    action: 'STAFF_CREATED',
    entityType: 'StaffUser',
    entityId: 'u1',
  };

  const dataOf = (mock: jest.Mock) =>
    (mock.mock.calls[0] as [{ data: Record<string, unknown> }])[0].data;

  it('redacts before and after when writing', async () => {
    const txCreate = jest.fn().mockResolvedValue({});

    await service.record({ auditLog: { create: txCreate } } as never, {
      ...baseInput,
      before: { password: 'old', nested: { token: 'abc' } },
      after: {
        password: 'new',
        email: 'ana@example.cl',
        note: 'x'.repeat(1500),
      },
    });

    const data = dataOf(txCreate);
    expect(data.before).toEqual({
      password: '[oculto]',
      nested: { token: '[oculto]' },
    });
    expect(data.after).toEqual({
      password: '[oculto]',
      email: 'ana@example.cl',
      note: `${'x'.repeat(999)}…`,
    });
  });

  it('does not write null payloads into the Json columns', async () => {
    const txCreate = jest.fn().mockResolvedValue({});

    await service.record({ auditLog: { create: txCreate } } as never, {
      ...baseInput,
      before: undefined,
    });

    expect(dataOf(txCreate).before).toBeUndefined();
    expect(dataOf(txCreate).after).toBeUndefined();
  });

  it('trims the reason and caps it at 500 characters', async () => {
    const txCreate = jest.fn().mockResolvedValue({});
    const client = { auditLog: { create: txCreate } } as never;

    await service.record(client, {
      ...baseInput,
      reason: `  ${'r'.repeat(800)}  `,
    });
    expect(dataOf(txCreate).reason).toBe('r'.repeat(500));

    txCreate.mockClear();
    await service.record(client, { ...baseInput, reason: '   ' });
    expect(dataOf(txCreate).reason).toBeNull();
  });

  describe('failures', () => {
    const payload = { password: 'AUD-secret-value' };
    const leaky = Object.assign(
      new Error(`Invalid create() invocation: ${JSON.stringify(payload)}`),
      { code: 'P2002' },
    );
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });

    afterEach(() => warn.mockRestore());

    it('swallows a failure without a transaction and logs only the action, entity and code', async () => {
      globalCreate.mockRejectedValue(leaky);

      await expect(
        service.record(null, { ...baseInput, after: payload }),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String((warn.mock.calls[0] as unknown[])[0]);
      expect(logged).toBe(
        'No se pudo registrar la auditoría STAFF_CREATED (StaffUser): P2002',
      );
      expect(logged).not.toContain('AUD-secret-value');
      expect(logged).not.toContain('Invalid create()');
    });

    it('falls back to the error name and survives a synchronous failure', async () => {
      globalCreate.mockImplementation(() => {
        throw new TypeError('boom');
      });

      await expect(service.record(null, baseInput)).resolves.toBeUndefined();
      expect(String((warn.mock.calls[0] as unknown[])[0])).toContain(
        'TypeError',
      );
    });

    it('propagates a failure of the transaction client', async () => {
      const txCreate = jest.fn().mockRejectedValue(leaky);

      await expect(
        service.record({ auditLog: { create: txCreate } } as never, baseInput),
      ).rejects.toBe(leaky);
      expect(warn).not.toHaveBeenCalled();
    });

    it('propagates a failure without a transaction when failClosed is set', async () => {
      globalCreate.mockRejectedValue(leaky);

      await expect(
        service.record(null, baseInput, { failClosed: true }),
      ).rejects.toBe(leaky);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('auditActorKind', () => {
    it('tells people, platform operators and automatic actions apart', () => {
      expect(
        auditActorKind({ actorStaffUserId: 's1', actorPlatformAdminId: null }),
      ).toBe('STAFF');
      expect(
        auditActorKind({ actorStaffUserId: null, actorPlatformAdminId: 'p1' }),
      ).toBe('PLATFORM');
      expect(
        auditActorKind({ actorStaffUserId: null, actorPlatformAdminId: null }),
      ).toBe('SYSTEM');
    });
  });
});
