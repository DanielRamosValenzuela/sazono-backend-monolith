import { Logger } from '@nestjs/common';
import { LeadIntent, PlatformAdminStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { MailConfigService } from '../../mail/application/mail-config.service';
import type { MailService } from '../../mail/application/mail.service';
import {
  LEAD_MAX_PER_DAY,
  LEAD_MAX_PER_HOUR,
  LeadNotificationService,
} from './lead-notification.service';

const NOW = new Date('2026-12-05T12:00:00.000Z');

const lead = {
  id: 'lead-1',
  name: 'Ana Diaz',
  email: 'ana@resto.cl',
  phone: '+56911112222',
  businessName: 'Mi Restaurante',
  intent: LeadIntent.DEMO_REQUEST,
  message: 'Quiero una demo',
};

function build(
  options: {
    enabled?: boolean;
    configured?: string[];
    recent?: Array<{ toAddress: string; createdAt: Date }>;
  } = {},
) {
  const enqueue = jest.fn().mockResolvedValue({ queued: true });
  const emailFindMany = jest.fn().mockResolvedValue(options.recent ?? []);
  const adminFindMany = jest
    .fn()
    .mockResolvedValue([{ authUserId: 'auth-1' }, { authUserId: 'auth-2' }]);
  const getUsersByIds = jest.fn().mockResolvedValue([
    { authUserId: 'auth-1', email: 'Admin@Sazono.cl' },
    { authUserId: 'auth-2', email: null },
  ]);
  const service = new LeadNotificationService(
    {
      emailOutbox: { findMany: emailFindMany },
      platformAdmin: { findMany: adminFindMany },
    } as unknown as PrismaService,
    {
      enabled: options.enabled ?? true,
      enqueue,
    } as unknown as MailService,
    {
      leadNotifyEmails: options.configured ?? [],
      uiPublicUrl: 'https://app.sazono.test',
    } as unknown as MailConfigService,
    { getUsersByIds } as unknown as AuthProvider,
  );

  return { service, enqueue, emailFindMany, adminFindMany, getUsersByIds };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('LeadNotificationService', () => {
  it('does nothing and touches no table when the mail channel is off', async () => {
    const { service, enqueue, emailFindMany, adminFindMany } = build({
      enabled: false,
      configured: ['ops@sazono.cl'],
    });

    await service.notify(lead);

    expect(enqueue).not.toHaveBeenCalled();
    expect(emailFindMany).not.toHaveBeenCalled();
    expect(adminFindMany).not.toHaveBeenCalled();
  });

  it('queues one email per configured recipient with a per recipient dedupe key', async () => {
    const { service, enqueue, adminFindMany } = build({
      configured: ['ops@sazono.cl', 'socio@sazono.cl'],
    });

    await service.notify(lead);

    expect(adminFindMany).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(1, {
      template: 'LEAD_NOTIFICATION',
      to: 'ops@sazono.cl',
      locale: 'es',
      payload: {
        leadId: 'lead-1',
        name: 'Ana Diaz',
        email: 'ana@resto.cl',
        phone: '+56911112222',
        businessName: 'Mi Restaurante',
        intent: 'DEMO_REQUEST',
        message: 'Quiero una demo',
        adminUrl: 'https://app.sazono.test/es/admin/leads',
      },
      dedupeKey: 'lead:lead-1:ops@sazono.cl',
      expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
    });
    expect(enqueue.mock.calls[1][0].dedupeKey).toBe(
      'lead:lead-1:socio@sazono.cl',
    );
  });

  it('falls back to the active platform admins with a known email', async () => {
    const { service, enqueue, adminFindMany, getUsersByIds } = build();

    await service.notify(lead);

    expect(adminFindMany).toHaveBeenCalledWith({
      where: { status: PlatformAdminStatus.ACTIVE },
      select: { authUserId: true },
      take: 5,
    });
    expect(getUsersByIds).toHaveBeenCalledWith(['auth-1', 'auth-2']);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0].to).toBe('admin@sazono.cl');
  });

  it('clips a long message to 1000 characters and keeps nulls', async () => {
    const { service, enqueue } = build({ configured: ['ops@sazono.cl'] });

    await service.notify({
      ...lead,
      phone: null,
      businessName: null,
      message: 'm'.repeat(5000),
    });

    const { payload } = enqueue.mock.calls[0][0];

    expect(payload.message).toHaveLength(1000);
    expect(payload.phone).toBeNull();
    expect(payload.businessName).toBeNull();
  });

  it('reads the recent notices with one query and skips only the recipient over a limit', async () => {
    const recent = [
      ...Array.from({ length: LEAD_MAX_PER_HOUR }, () => ({
        toAddress: 'ops@sazono.cl',
        createdAt: new Date(NOW.getTime() - 5 * 60_000),
      })),
      ...Array.from({ length: LEAD_MAX_PER_DAY }, (_, index) => ({
        toAddress: 'socio@sazono.cl',
        createdAt: new Date(NOW.getTime() - (2 + index * 0.5) * 3_600_000),
      })),
      { toAddress: 'otro@sazono.cl', createdAt: NOW },
    ];
    const { service, enqueue, emailFindMany } = build({
      configured: [
        'ops@sazono.cl',
        'socio@sazono.cl',
        'otro@sazono.cl',
        'libre@sazono.cl',
      ],
      recent,
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    await service.notify(lead);

    expect(emailFindMany).toHaveBeenCalledTimes(1);
    expect(emailFindMany.mock.calls[0][0].where.template).toBe(
      'LEAD_NOTIFICATION',
    );
    expect(enqueue.mock.calls.map(([input]) => input.to)).toEqual([
      'otro@sazono.cl',
      'libre@sazono.cl',
    ]);
  });

  it('warns without throwing when nobody can be notified', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, enqueue, getUsersByIds } = build();
    getUsersByIds.mockResolvedValue([]);

    await expect(service.notify(lead)).resolves.toBeUndefined();

    expect(enqueue).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@resto.cl');
  });

  it('tolerates a missing outbox table with one warning per hour', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, emailFindMany } = build({ configured: ['ops@sazono.cl'] });
    emailFindMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('x', {
        code: 'P2021',
        clientVersion: 'test',
      }),
    );

    await expect(service.notify(lead)).resolves.toBeUndefined();
    await expect(service.notify(lead)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rethrows unexpected failures so the caller can log them', async () => {
    const { service, emailFindMany } = build({ configured: ['ops@sazono.cl'] });
    emailFindMany.mockRejectedValue(new Error('db down'));

    await expect(service.notify(lead)).rejects.toThrow('db down');
  });
});
