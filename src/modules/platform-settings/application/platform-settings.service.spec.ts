import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PlatformAdminStatus, PlatformRole, Prisma } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  PlatformSettingsService,
  SETTING_AUDIT_ENTITY,
  SETTING_AUDIT_RESET,
  SETTING_AUDIT_UPDATED,
} from './platform-settings.service';

type Row = {
  key: string;
  value: unknown;
  version: number;
  updatedAt: Date;
  updatedByPlatformAdminId: string | null;
};

const ACTOR = { profileId: 'admin-1', authUserId: 'auth-1' };
const META = { ip: '10.0.0.1', userAgent: 'jest' };
const WHEN = new Date('2026-12-08T15:00:00.000Z');

function missingTable(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('missing', {
    code: 'P2021',
    clientVersion: 'test',
  });
}

function build(
  options: {
    rows?: Row[];
    env?: Record<string, unknown>;
    adminActive?: boolean;
    adminRole?: PlatformRole;
    findManyError?: Error;
  } = {},
) {
  const rows = new Map<string, Row>(
    (options.rows ?? []).map((row) => [row.key, row]),
  );
  const record = jest.fn().mockResolvedValue(undefined);
  const platformSetting = {
    findMany: jest.fn().mockImplementation(() => {
      if (options.findManyError) {
        return Promise.reject(options.findManyError);
      }

      return Promise.resolve([...rows.values()]);
    }),
    findUnique: jest
      .fn()
      .mockImplementation(({ where }: { where: { key: string } }) =>
        Promise.resolve(rows.get(where.key) ?? null),
      ),
    updateMany: jest
      .fn()
      .mockImplementation(
        ({
          where,
          data,
        }: {
          where: { key: string; version: number };
          data: { value: unknown; updatedByPlatformAdminId: string };
        }) => {
          const row = rows.get(where.key);

          if (!row || row.version !== where.version) {
            return Promise.resolve({ count: 0 });
          }

          rows.set(where.key, {
            ...row,
            value: data.value,
            version: row.version + 1,
            updatedByPlatformAdminId: data.updatedByPlatformAdminId,
          });

          return Promise.resolve({ count: 1 });
        },
      ),
    createMany: jest.fn().mockImplementation(
      ({
        data,
      }: {
        data: Array<{
          key: string;
          value: unknown;
          updatedByPlatformAdminId: string;
        }>;
      }) => {
        const [entry] = data;

        if (rows.has(entry.key)) {
          return Promise.resolve({ count: 0 });
        }

        rows.set(entry.key, {
          ...entry,
          version: 1,
          updatedAt: WHEN,
        });

        return Promise.resolve({ count: 1 });
      },
    ),
    deleteMany: jest
      .fn()
      .mockImplementation(
        ({ where }: { where: { key: string; version: number } }) => {
          const row = rows.get(where.key);

          if (!row || row.version !== where.version) {
            return Promise.resolve({ count: 0 });
          }

          rows.delete(where.key);

          return Promise.resolve({ count: 1 });
        },
      ),
  };
  const tx = { platformSetting, $executeRaw: jest.fn() };
  const prisma = {
    platformSetting,
    platformAdmin: {
      findFirst: jest.fn().mockResolvedValue(
        options.adminActive === false
          ? null
          : {
              id: ACTOR.profileId,
              status: PlatformAdminStatus.ACTIVE,
              role: options.adminRole ?? PlatformRole.OWNER,
            },
      ),
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: ACTOR.profileId, firstName: 'Ana', lastName: 'Diaz' },
        ]),
    },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest
      .fn()
      .mockImplementation((callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
  };
  const config = {
    get: (name: string) => options.env?.[name],
  } as unknown as ConfigService;
  const service = new PlatformSettingsService(
    prisma as unknown as PrismaService,
    config,
    { record } as unknown as AuditService,
  );

  return { service, prisma, platformSetting, record, rows, tx };
}

function row(key: string, value: unknown, version = 1): Row {
  return {
    key,
    value,
    version,
    updatedAt: WHEN,
    updatedByPlatformAdminId: ACTOR.profileId,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('PlatformSettingsService reads', () => {
  it('falls back to the environment, then to the default, when the table is empty', async () => {
    const { service } = build({
      env: {
        MAIL_FROM: 'Sazono <env@sazono.test>',
        LEAD_NOTIFY_EMAILS: 'a@x.cl',
      },
    });

    await service.refresh();

    expect(service.get('mail.from')).toBe('Sazono <env@sazono.test>');
    expect(service.sourceOf('mail.from')).toBe('env');
    expect(service.get('mail.leadNotifyEmails')).toEqual(['a@x.cl']);
    expect(service.get('mail.replyTo')).toBeNull();
    expect(service.sourceOf('mail.replyTo')).toBe('default');
    expect(service.get('staffApp.minVersionCode')).toBe(0);
    expect(service.get('realtime.branchPulseEnabled')).toBe(true);
  });

  it('prefers the stored value over the environment, even an empty list', async () => {
    const { service } = build({
      rows: [
        row('mail.from', 'Sazono <db@sazono.test>'),
        row('mail.leadNotifyEmails', []),
      ],
      env: {
        MAIL_FROM: 'Sazono <env@sazono.test>',
        LEAD_NOTIFY_EMAILS: 'a@x.cl',
      },
    });

    await service.refresh();

    expect(service.get('mail.from')).toBe('Sazono <db@sazono.test>');
    expect(service.sourceOf('mail.from')).toBe('db');
    expect(service.get('mail.leadNotifyEmails')).toEqual([]);
  });

  it('ignores invalid or unknown stored rows instead of failing', async () => {
    const { service } = build({
      rows: [
        row('mail.from', 'no-es-un-correo'),
        row('mail.fantasma', 'x'),
        row('staffApp.minVersionCode', 7),
      ],
    });

    await service.refresh();

    expect(service.get('mail.from')).toBeNull();
    expect(service.get('staffApp.minVersionCode')).toBe(7);
  });

  it('keeps working on the environment when the table does not exist yet', async () => {
    const { service } = build({
      findManyError: missingTable(),
      env: { MAIL_FROM: 'Sazono <env@sazono.test>' },
    });

    await service.onModuleInit();

    expect(service.isTableMissing()).toBe(true);
    expect(service.get('mail.from')).toBe('Sazono <env@sazono.test>');
    await expect(service.listForAdmin()).resolves.toMatchObject({
      tableMissing: true,
    });
  });

  it('keeps the last good snapshot when a refresh fails', async () => {
    const { service, platformSetting } = build({
      rows: [row('staffApp.minVersionCode', 9)],
    });

    await service.refresh();
    platformSetting.findMany.mockRejectedValue(new Error('db down'));
    await service.refresh();

    expect(service.get('staffApp.minVersionCode')).toBe(9);
  });

  it('treats an empty or null result as no overrides', async () => {
    const { service, platformSetting } = build();

    platformSetting.findMany.mockResolvedValue(null);
    await service.refresh();

    expect(service.get('staffApp.minVersionCode')).toBe(0);
  });

  it('lists every setting with source, version and who changed it', async () => {
    const { service } = build({
      rows: [row('staffApp.latestVersionName', '1.4.2', 3)],
      env: { STAFF_APP_DOWNLOAD_URL: 'https://x.cl/app.apk' },
    });

    const { tableMissing, items } = await service.listForAdmin();
    const byKey = new Map(items.map((item) => [item.key, item]));

    expect(tableMissing).toBe(false);
    expect(items).toHaveLength(7);
    expect(byKey.get('staffApp.latestVersionName')).toMatchObject({
      value: '1.4.2',
      source: 'db',
      version: 3,
      updatedBy: { platformAdminId: 'admin-1', name: 'Ana Diaz' },
      public: true,
    });
    expect(byKey.get('staffApp.downloadUrl')).toMatchObject({
      value: 'https://x.cl/app.apk',
      source: 'env',
      version: 0,
      updatedBy: null,
    });
    expect(byKey.get('mail.from')).toMatchObject({
      requiresReason: true,
      source: 'default',
    });
    expect(byKey.get('staffApp.downloadUrl')).toMatchObject({
      requiresReason: true,
      sensitivity: 'high',
    });
    expect(byKey.get('staffApp.latestVersionName')).toMatchObject({
      requiresReason: false,
    });
  });

  it('ignores a non https download link coming from the environment', async () => {
    const { service } = build({
      env: { STAFF_APP_DOWNLOAD_URL: 'http://x.cl/app.apk' },
    });

    await service.refresh();

    expect(service.get('staffApp.downloadUrl')).toBeNull();
    expect(service.sourceOf('staffApp.downloadUrl')).toBe('default');
  });
});

describe('PlatformSettingsService updates', () => {
  it('creates a row, audits it in the same transaction and refreshes the snapshot', async () => {
    const { service, record, tx } = build();

    const result = await service.update(
      ACTOR,
      {
        changes: [
          {
            key: 'mail.leadNotifyEmails',
            expectedVersion: 0,
            value: ['Nuevo@Sazono.cl'],
          },
        ],
      },
      META,
    );

    expect(service.get('mail.leadNotifyEmails')).toEqual(['nuevo@sazono.cl']);
    expect(result.items[0]).toMatchObject({
      key: 'mail.leadNotifyEmails',
      source: 'db',
      version: 1,
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: SETTING_AUDIT_UPDATED,
        entityType: SETTING_AUDIT_ENTITY,
        entityId: 'mail.leadNotifyEmails',
        actorPlatformAdminId: 'admin-1',
        restaurantId: null,
        after: { value: ['nuevo@sazono.cl'] },
        before: undefined,
        ip: '10.0.0.1',
      }),
    );
  });

  it('records before and after on an update and bumps the version', async () => {
    const { service, record, rows } = build({
      rows: [row('staffApp.latestVersionName', '1.0', 2)],
    });

    await service.update(
      ACTOR,
      {
        changes: [
          {
            key: 'staffApp.latestVersionName',
            expectedVersion: 2,
            value: '1.1',
          },
        ],
      },
      META,
    );

    expect(rows.get('staffApp.latestVersionName')?.version).toBe(3);
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { value: '1.0' },
        after: { value: '1.1' },
      }),
    );
  });

  it('rejects a stale version with the current one and writes nothing else', async () => {
    const { service, record, rows } = build({
      rows: [row('staffApp.latestVersionName', '1.0', 4)],
    });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            {
              key: 'mail.replyTo',
              expectedVersion: 0,
              value: 'a@sazono.cl',
            },
            {
              key: 'staffApp.latestVersionName',
              expectedVersion: 3,
              value: '2.0',
            },
          ],
        },
        META,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SETTING_VERSION_CONFLICT',
        key: 'staffApp.latestVersionName',
        currentVersion: 4,
      },
    });
    expect(
      await Promise.resolve(rows.get('staffApp.latestVersionName')?.value),
    ).toBe('1.0');
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('reports a conflict when somebody creates the same row first', async () => {
    const { service, platformSetting } = build();

    platformSetting.createMany.mockResolvedValue({ count: 0 });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'mail.replyTo', expectedVersion: 0, value: 'a@sazono.cl' },
          ],
        },
        META,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('resets a setting by deleting its row and audits the reset', async () => {
    const { service, record, rows } = build({
      rows: [row('mail.replyTo', 'a@sazono.cl', 2)],
      env: { MAIL_REPLY_TO: 'env@sazono.cl' },
    });

    await service.update(
      ACTOR,
      { changes: [{ key: 'mail.replyTo', expectedVersion: 2, reset: true }] },
      META,
    );

    expect(rows.has('mail.replyTo')).toBe(false);
    expect(service.get('mail.replyTo')).toBe('env@sazono.cl');
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: SETTING_AUDIT_RESET,
        before: { value: 'a@sazono.cl' },
        after: undefined,
      }),
    );
  });

  it('does nothing when resetting a setting that has no row', async () => {
    const { service, record, platformSetting } = build();

    await service.update(
      ACTOR,
      { changes: [{ key: 'mail.replyTo', expectedVersion: 0, reset: true }] },
      META,
    );

    expect(platformSetting.deleteMany).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('requires a reason for sensitive settings and stores it', async () => {
    const { service, record } = build();
    const change = {
      key: 'mail.from',
      expectedVersion: 0,
      value: 'Sazono <hola@sazono.cl>',
    };

    await expect(
      service.update(ACTOR, { changes: [change], reason: 'corto' }, META),
    ).rejects.toMatchObject({ response: { code: 'SETTING_REASON_REQUIRED' } });

    await service.update(
      ACTOR,
      { changes: [change], reason: ' Nuevo dominio verificado ' },
      META,
    );

    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'Nuevo dominio verificado' }),
    );
  });

  it('requires a reason to change the public staff app download link and stores it', async () => {
    const { service, record, prisma } = build();
    const change = {
      key: 'staffApp.downloadUrl',
      expectedVersion: 0,
      value: 'https://play.google.com/store/apps/details?id=cl.sazono',
    };

    await expect(
      service.update(ACTOR, { changes: [change] }, META),
    ).rejects.toMatchObject({ response: { code: 'SETTING_REASON_REQUIRED' } });
    await expect(
      service.update(ACTOR, { changes: [change], reason: 'corto' }, META),
    ).rejects.toMatchObject({ response: { code: 'SETTING_REASON_REQUIRED' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await service.update(
      ACTOR,
      { changes: [change], reason: ' Pasamos a la tienda oficial ' },
      META,
    );

    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'Pasamos a la tienda oficial' }),
    );
  });

  it('also requires a reason to reset the download link back to the environment value', async () => {
    const { service, prisma } = build({
      rows: [row('staffApp.downloadUrl', 'https://x.cl/app.apk', 2)],
    });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'staffApp.downloadUrl', expectedVersion: 2, reset: true },
          ],
        },
        META,
      ),
    ).rejects.toMatchObject({ response: { code: 'SETTING_REASON_REQUIRED' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an http download link before asking for the reason', async () => {
    const { service } = build();

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            {
              key: 'staffApp.downloadUrl',
              expectedVersion: 0,
              value: 'http://x.cl/app.apk',
            },
          ],
          reason: 'Cambio de enlace de descarga',
        },
        META,
      ),
    ).rejects.toMatchObject({
      response: { code: 'SETTING_INVALID_VALUE', rule: 'https_required' },
    });
  });

  it('keeps the other staff app fields without a reason when only the version name changes', async () => {
    const { service } = build();

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            {
              key: 'staffApp.latestVersionName',
              expectedVersion: 0,
              value: '1.5.0',
            },
          ],
        },
        META,
      ),
    ).resolves.toBeDefined();
  });

  it('warns when the minimum app version goes up', async () => {
    const { service } = build({ rows: [row('staffApp.minVersionCode', 5)] });

    await service.refresh();

    const raised = await service.update(
      ACTOR,
      {
        changes: [
          { key: 'staffApp.minVersionCode', expectedVersion: 1, value: 9 },
        ],
        reason: 'Todas las tablets ya tienen la 9',
      },
      META,
    );
    const lowered = await service.update(
      ACTOR,
      {
        changes: [
          { key: 'staffApp.minVersionCode', expectedVersion: 2, value: 3 },
        ],
        reason: 'Revertimos la versión 9',
      },
      META,
    );

    expect(raised.warnings).toEqual([
      { key: 'staffApp.minVersionCode', code: 'MIN_VERSION_RAISED' },
    ]);
    expect(lowered.warnings).toEqual([]);
  });

  it.each([
    [
      'unknown key',
      [{ key: 'nope.nada', expectedVersion: 0, value: 'x' }],
      'SETTING_UNKNOWN',
    ],
    [
      'duplicate key',
      [
        { key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' },
        { key: 'mail.replyTo', expectedVersion: 0, value: 'b@x.cl' },
      ],
      'SETTING_DUPLICATE_KEY',
    ],
    [
      'value and reset together',
      [
        {
          key: 'mail.replyTo',
          expectedVersion: 0,
          value: 'a@x.cl',
          reset: true,
        },
      ],
      'SETTING_INVALID_VALUE',
    ],
    [
      'neither value nor reset',
      [{ key: 'mail.replyTo', expectedVersion: 0 }],
      'SETTING_INVALID_VALUE',
    ],
    [
      'bad value',
      [
        {
          key: 'staffApp.downloadUrl',
          expectedVersion: 0,
          value: 'http://x.cl',
        },
      ],
      'SETTING_INVALID_VALUE',
    ],
    ['no changes', [], 'SETTING_INVALID_VALUE'],
  ])(
    'rejects %s before touching the database',
    async (_name, changes, code) => {
      const { service, prisma } = build();

      await expect(
        service.update(ACTOR, { changes }, META),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code }) as unknown,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('names the broken rule and key for an invalid value', async () => {
    const { service } = build();

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            {
              key: 'staffApp.downloadUrl',
              expectedVersion: 0,
              value: 'http://x.cl/app.apk',
            },
          ],
        },
        META,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SETTING_INVALID_VALUE',
        key: 'staffApp.downloadUrl',
        rule: 'https_required',
      },
    });
  });

  it('refuses a platform admin that is no longer active', async () => {
    const { service, prisma } = build({ adminActive: false });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' },
          ],
        },
        META,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a disabled platform admin even if the row still exists', async () => {
    const { service, prisma } = build();

    prisma.platformAdmin.findFirst.mockResolvedValue({
      id: ACTOR.profileId,
      status: PlatformAdminStatus.DISABLED,
      role: PlatformRole.OWNER,
    });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' },
          ],
        },
        META,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PLATFORM_ADMIN_INACTIVE' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a SUPPORT platform admin with PLATFORM_OWNER_REQUIRED', async () => {
    const { service, prisma } = build({ adminRole: PlatformRole.SUPPORT });

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' },
          ],
        },
        META,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PLATFORM_OWNER_REQUIRED' },
    });
    expect(prisma.platformAdmin.findFirst).toHaveBeenCalledWith({
      where: { id: ACTOR.profileId, authUserId: ACTOR.authUserId },
      select: { status: true, role: true },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 503 with a clear code when the table is missing', async () => {
    const { service, prisma } = build();

    prisma.$transaction.mockRejectedValue(missingTable());

    await expect(
      service.update(
        ACTOR,
        {
          changes: [
            { key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' },
          ],
        },
        META,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(service.isTableMissing()).toBe(true);
  });

  it('takes the advisory lock before reading the rows', async () => {
    const { service, tx, platformSetting } = build();

    await service.update(
      ACTOR,
      {
        changes: [{ key: 'mail.replyTo', expectedVersion: 0, value: 'a@x.cl' }],
      },
      META,
    );

    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      platformSetting.findUnique.mock.invocationCallOrder[0],
    );
  });
});

describe('PlatformSettingsService history', () => {
  it('maps audit rows to history entries with the actor name', async () => {
    const { service, prisma } = build();

    prisma.auditLog.findMany.mockResolvedValue([
      {
        id: 'a1',
        entityId: 'mail.replyTo',
        action: SETTING_AUDIT_RESET,
        before: { value: 'a@x.cl' },
        after: null,
        reason: null,
        actorPlatformAdminId: 'admin-1',
        createdAt: WHEN,
      },
      {
        id: 'a2',
        entityId: 'mail.replyTo',
        action: SETTING_AUDIT_UPDATED,
        before: null,
        after: { value: 'a@x.cl' },
        reason: 'Primer valor',
        actorPlatformAdminId: null,
        createdAt: WHEN,
      },
    ]);

    const { items } = await service.history('mail.replyTo', 20);

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entityType: SETTING_AUDIT_ENTITY, entityId: 'mail.replyTo' },
        take: 20,
      }),
    );
    expect(items).toEqual([
      {
        id: 'a1',
        key: 'mail.replyTo',
        action: 'RESET',
        before: 'a@x.cl',
        after: null,
        reason: null,
        actorName: 'Ana Diaz',
        createdAt: WHEN.toISOString(),
      },
      expect.objectContaining({
        id: 'a2',
        action: 'UPDATED',
        after: 'a@x.cl',
        actorName: null,
      }),
    ]);
  });

  it('caps the page size and rejects an unknown key', async () => {
    const { service, prisma } = build();

    await service.history(undefined, 500);

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entityType: SETTING_AUDIT_ENTITY },
        take: 50,
      }),
    );
    await expect(service.history('nope.nada', 5)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
