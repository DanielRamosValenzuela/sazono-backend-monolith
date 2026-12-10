import * as bcrypt from 'bcryptjs';
import {
  APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS,
  AuthService,
} from '../../modules/auth/auth.service';
import type { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ApprovalPinService } from './approval-pin.service';

type AuditRow = { actor: string; action: string; createdAt: Date };
type Outcome = {
  code: string;
  retryAfterSeconds?: number;
  attemptsRemaining?: number;
  lockedUntil?: string;
  scope?: string;
};

function build() {
  const approver = {
    id: 'admin-1',
    pinHash: bcrypt.hashSync('1234', 4),
    pinFailedAttempts: 0,
    pinLockedUntil: null as Date | null,
    approvalPinFailedAttempts: 0,
    approvalPinLockedUntil: null as Date | null,
  };
  const audit: AuditRow[] = [];
  const state = { attempts: 0, lockedUntil: null as Date | null };

  const prisma = {
    auditLog: {
      findMany: jest.fn(
        ({
          where,
          take,
        }: {
          where: { actorStaffUserId: string };
          take: number;
        }) =>
          Promise.resolve(
            audit
              .filter(
                (row) =>
                  row.actor === where.actorStaffUserId &&
                  row.action.endsWith('_APPROVAL_FAILED'),
              )
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, take),
          ),
      ),
    },
    staffUserBranchRole: {
      findFirst: jest.fn(() =>
        Promise.resolve({
          staffUser: {
            ...approver,
            approvalPinFailedAttempts: state.attempts,
            approvalPinLockedUntil: state.lockedUntil,
          },
        }),
      ),
    },
    staffUser: {
      update: jest.fn(() => {
        state.attempts = 0;
        state.lockedUntil = null;
        return Promise.resolve({});
      }),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    $queryRaw: jest.fn((sql: { values: unknown[] }) => {
      if (state.lockedUntil && state.lockedUntil > new Date()) {
        return Promise.resolve([]);
      }

      const max = sql.values[0] as number;
      state.attempts += 1;
      if (state.attempts >= max) {
        state.attempts = 0;
        state.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
      }

      return Promise.resolve([
        { attempts: state.attempts, locked_until: state.lockedUntil },
      ]);
    }),
  } as unknown as PrismaService;

  const record = jest.fn(
    (_tx: unknown, entry: { actorStaffUserId: string; action: string }) => {
      audit.push({
        actor: entry.actorStaffUserId,
        action: entry.action,
        createdAt: new Date(),
      });
      return Promise.resolve();
    },
  );
  const auditService = { record } as unknown as AuditService;

  const authService = new AuthService(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const service = new ApprovalPinService(prisma, authService, auditService);

  const attemptFull = (
    actor: string,
    pin: string,
    codePrefix: 'DISCOUNT' | 'REFUND' = 'DISCOUNT',
  ) =>
    service
      .verify(
        { staffUserId: actor, restaurantId: 'rest-1' },
        'branch-1',
        'admin-1',
        pin,
        { ip: null, userAgent: null },
        {
          failureAction: `${codePrefix}_APPROVAL_FAILED`,
          codePrefix,
          entityContext: {},
          blockedMessage: 'blocked',
        },
      )
      .then(
        (): Outcome => ({ code: 'OK' }),
        (error: { response: Outcome }): Outcome => error.response,
      );
  const attempt = async (
    actor: string,
    pin: string,
    codePrefix: 'DISCOUNT' | 'REFUND' = 'DISCOUNT',
  ) => (await attemptFull(actor, pin, codePrefix)).code;

  return { attempt, attemptFull, audit, state, record, service };
}

describe('ApprovalPinService global approver lock', () => {
  it('does not lock the approver for actor B after 5 wrong PINs by actor A', async () => {
    const ctx = build();

    for (let i = 0; i < 5; i += 1) {
      expect(await ctx.attempt('cashier-a', '0000')).toBe(
        'DISCOUNT_PIN_INVALID',
      );
    }

    expect(await ctx.attempt('cashier-a', '1234')).toBe(
      'DISCOUNT_APPROVAL_BLOCKED',
    );
    expect(ctx.state.lockedUntil).toBeNull();
    expect(await ctx.attempt('cashier-b', '1234')).toBe('OK');
  });

  it('locks the approver only after the global threshold across actors', async () => {
    const ctx = build();
    const limit = APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS;

    for (let i = 0; i < limit - 1; i += 1) {
      await ctx.attempt(`cashier-${i}`, '0000');
    }
    expect(ctx.state.lockedUntil).toBeNull();

    await ctx.attempt('cashier-last', '0000');
    expect(ctx.state.lockedUntil).not.toBeNull();
    expect(await ctx.attempt('cashier-ok', '1234')).toBe('DISCOUNT_PIN_LOCKED');
  });

  it('writes the failure row fail-closed and propagates a failed audit write', async () => {
    const ctx = build();

    expect(await ctx.attempt('cashier-a', '0000')).toBe('DISCOUNT_PIN_INVALID');
    expect(ctx.record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ action: 'DISCOUNT_APPROVAL_FAILED' }),
      { failClosed: true },
    );

    ctx.record.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      ctx.service.verify(
        { staffUserId: 'cashier-a', restaurantId: 'rest-1' },
        'branch-1',
        'admin-1',
        '0000',
        { ip: null, userAgent: null },
        {
          failureAction: 'DISCOUNT_APPROVAL_FAILED',
          codePrefix: 'DISCOUNT',
          entityContext: {},
          blockedMessage: 'blocked',
        },
      ),
    ).rejects.toThrow('audit down');
  });

  it('writes no failure row for attempts refused by a locked approver', async () => {
    const ctx = build();
    ctx.state.lockedUntil = new Date(Date.now() + 60_000);

    expect(await ctx.attempt('cashier-a', '1234')).toBe('DISCOUNT_PIN_LOCKED');
    expect(await ctx.attempt('cashier-a', '0000')).toBe('DISCOUNT_PIN_LOCKED');
    expect(ctx.audit).toHaveLength(0);
    expect(ctx.record).not.toHaveBeenCalled();
  });

  it('shares one failure counter between refund and discount approvals', async () => {
    const ctx = build();

    for (let i = 0; i < 3; i += 1) {
      expect(await ctx.attempt('cashier-a', '0000', 'DISCOUNT')).toBe(
        'DISCOUNT_PIN_INVALID',
      );
    }
    for (let i = 0; i < 2; i += 1) {
      expect(await ctx.attempt('cashier-a', '0000', 'REFUND')).toBe(
        'REFUND_PIN_INVALID',
      );
    }

    expect(await ctx.attempt('cashier-a', '1234', 'REFUND')).toBe(
      'REFUND_APPROVAL_BLOCKED',
    );
    expect(await ctx.attempt('cashier-a', '1234', 'DISCOUNT')).toBe(
      'DISCOUNT_APPROVAL_BLOCKED',
    );
  });

  it('tells a blocked requester how many seconds are left in the window', async () => {
    const ctx = build();
    const now = Date.now();
    for (let i = 0; i < 5; i += 1) {
      ctx.audit.push({
        actor: 'cashier-a',
        action: 'REFUND_APPROVAL_FAILED',
        createdAt: new Date(now - (i + 1) * 60_000),
      });
    }

    const blocked = await ctx.attemptFull('cashier-a', '1234');

    expect(blocked.code).toBe('DISCOUNT_APPROVAL_BLOCKED');
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(599);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(601);
  });

  it('tells how long a locked approver stays locked', async () => {
    const ctx = build();
    ctx.state.lockedUntil = new Date(Date.now() + 120_000);

    const locked = await ctx.attemptFull('cashier-a', '1234');

    expect(locked.code).toBe('DISCOUNT_PIN_LOCKED');
    expect(locked.retryAfterSeconds).toBeGreaterThanOrEqual(119);
    expect(locked.retryAfterSeconds).toBeLessThanOrEqual(121);
  });

  it('tells a requester how many wrong PINs are left in the window', async () => {
    const ctx = build();
    const remaining: (number | undefined)[] = [];

    for (let i = 0; i < 5; i += 1) {
      remaining.push(
        (await ctx.attemptFull('cashier-a', '0000')).attemptsRemaining,
      );
    }

    expect(remaining).toEqual([4, 3, 2, 1, 0]);
  });

  it('adds the wait to the last wrong PIN of a requester', async () => {
    const ctx = build();

    for (let i = 0; i < 4; i += 1) {
      await ctx.attempt('cashier-a', '0000');
    }

    const last = await ctx.attemptFull('cashier-a', '0000');

    expect(last.code).toBe('DISCOUNT_PIN_INVALID');
    expect(last.attemptsRemaining).toBe(0);
    expect(last.retryAfterSeconds).toBeGreaterThanOrEqual(899);
    expect(last.retryAfterSeconds).toBeLessThanOrEqual(901);
    expect(last.scope).toBe('requester');
  });

  it('caps the attempts left by the approver global budget', async () => {
    const ctx = build();
    const limit = APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS;

    for (let i = 0; i < limit - 3; i += 1) {
      await ctx.attempt(`cashier-${i}`, '0000');
    }

    const outcome = await ctx.attemptFull('cashier-x', '0000');

    expect(outcome.attemptsRemaining).toBe(2);
  });

  it('answers the wrong PIN that trips the approver lock with attemptsRemaining 0 and the wait', async () => {
    const ctx = build();
    const limit = APPROVAL_PIN_GLOBAL_MAX_FAILED_ATTEMPTS;

    for (let i = 0; i < limit - 1; i += 1) {
      await ctx.attempt(`cashier-${i}`, '0000');
    }

    const tripped = await ctx.attemptFull('cashier-last', '0000');

    expect(tripped.code).toBe('DISCOUNT_PIN_INVALID');
    expect(tripped.attemptsRemaining).toBe(0);
    expect(tripped.retryAfterSeconds).toBeGreaterThanOrEqual(899);
    expect(tripped.scope).toBeUndefined();
  });

  it('returns lockedUntil with the locked answer', async () => {
    const ctx = build();
    ctx.state.lockedUntil = new Date(Date.now() + 120_000);

    const locked = await ctx.attemptFull('cashier-a', '1234');

    expect(locked.attemptsRemaining).toBe(0);
    expect(locked.lockedUntil).toBe(ctx.state.lockedUntil.toISOString());
  });
});
