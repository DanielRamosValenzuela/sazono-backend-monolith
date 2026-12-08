import type { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { MailConfigService } from '../../mail/application/mail-config.service';
import type { PlatformSettingsService } from './platform-settings.service';
import { SystemStatusService } from './system-status.service';

const STRONG = 's'.repeat(40);
const secureEnv = {
  NODE_ENV: 'production',
  JWT_ACCESS_TOKEN_SECRET: STRONG,
  JWT_REFRESH_TOKEN_SECRET: STRONG,
  PROXY_SHARED_SECRET: STRONG,
  SWAGGER_ENABLED: false,
};

function build(
  env: Record<string, unknown>,
  options: {
    mailEnabled?: boolean;
    recipients?: string[];
    failed?: number;
    admins?: number;
    outboxError?: Error;
  } = {},
) {
  const count = jest.fn().mockImplementation(({ where }: { where: object }) => {
    if (options.outboxError) {
      return Promise.reject(options.outboxError);
    }

    return Promise.resolve(
      JSON.stringify(where).includes('FAILED') ? (options.failed ?? 0) : 3,
    );
  });

  return new SystemStatusService(
    {
      emailOutbox: { count },
      platformAdmin: {
        count: jest.fn().mockResolvedValue(options.admins ?? 1),
      },
    } as unknown as PrismaService,
    { get: (name: string) => env[name] } as unknown as ConfigService,
    {
      enabled: options.mailEnabled ?? false,
      apiKey: env.MAIL_API_KEY ?? '',
      from: env.MAIL_FROM ?? '',
      uiPublicUrl: env.UI_PUBLIC_URL ?? '',
      leadNotifyEmails: options.recipients ?? [],
    } as unknown as MailConfigService,
    { sourceOf: () => 'env' } as unknown as PlatformSettingsService,
  );
}

function levelOf(
  checks: Array<{ id: string; level: string }>,
  id: string,
): string | undefined {
  return checks.find((check) => check.id === id)?.level;
}

describe('SystemStatusService', () => {
  it('reports a hardened production deployment as ok where it is configured', async () => {
    const { checks, nodeEnv } = await build(secureEnv).getStatus();

    expect(nodeEnv).toBe('production');
    expect(levelOf(checks, 'security.production')).toBe('ok');
    expect(levelOf(checks, 'security.jwtSecrets')).toBe('ok');
    expect(levelOf(checks, 'security.proxySecret')).toBe('ok');
    expect(levelOf(checks, 'security.swagger')).toBe('ok');
    expect(levelOf(checks, 'mail.enabled')).toBe('off');
    expect(levelOf(checks, 'payments.mercadoPago')).toBe('off');
    expect(levelOf(checks, 'push.firebase')).toBe('off');
  });

  it('flags a deployment that is not production and default secrets', async () => {
    const { checks } = await build({
      JWT_ACCESS_TOKEN_SECRET: 'change-me',
      JWT_REFRESH_TOKEN_SECRET: 'change-me-refresh',
      SWAGGER_ENABLED: true,
    }).getStatus();

    expect(levelOf(checks, 'security.production')).toBe('warning');
    expect(levelOf(checks, 'security.jwtSecrets')).toBe('warning');
    expect(levelOf(checks, 'security.proxySecret')).toBe('warning');
  });

  it('warns about Swagger exposed in production', async () => {
    const { checks } = await build({
      ...secureEnv,
      SWAGGER_ENABLED: true,
    }).getStatus();

    expect(levelOf(checks, 'security.swagger')).toBe('warning');
  });

  it('reports mail pieces, the outbox and the lead recipients without secrets', async () => {
    const env = {
      ...secureEnv,
      MAIL_API_KEY: 're_super_secret_key',
      MAIL_FROM: 'Sazono <hola@sazono.test>',
      UI_PUBLIC_URL: 'https://app.sazono.test',
    };
    const { checks } = await build(env, {
      mailEnabled: true,
      recipients: ['a@sazono.test', 'b@sazono.test'],
      failed: 2,
    }).getStatus();

    expect(levelOf(checks, 'mail.enabled')).toBe('ok');
    expect(levelOf(checks, 'mail.worker')).toBe('ok');
    expect(checks.find((check) => check.id === 'mail.outbox')).toEqual({
      id: 'mail.outbox',
      group: 'mail',
      level: 'warning',
      detail: { pending: 3, failed: 2 },
    });
    expect(checks.find((check) => check.id === 'mail.leadRecipients')).toEqual({
      id: 'mail.leadRecipients',
      group: 'mail',
      level: 'ok',
      detail: { source: 'env', count: 2 },
    });
    expect(JSON.stringify(checks)).not.toContain('re_super_secret_key');
    expect(JSON.stringify(checks)).not.toContain('hola@sazono.test');
  });

  it('falls back to the platform admins as lead recipients', async () => {
    const withAdmins = await build(secureEnv, { admins: 2 }).getStatus();
    const alone = await build(secureEnv, { admins: 0 }).getStatus();

    expect(
      withAdmins.checks.find((check) => check.id === 'mail.leadRecipients'),
    ).toMatchObject({ level: 'ok', detail: { source: 'admins', count: 2 } });
    expect(levelOf(alone.checks, 'mail.leadRecipients')).toBe('warning');
  });

  it('survives a missing outbox table', async () => {
    const { checks } = await build(secureEnv, {
      mailEnabled: true,
      outboxError: new Prisma.PrismaClientKnownRequestError('missing', {
        code: 'P2021',
        clientVersion: 'test',
      }),
    }).getStatus();

    expect(checks.find((check) => check.id === 'mail.outbox')).toMatchObject({
      level: 'warning',
      detail: { tableMissing: true },
    });
  });

  it('marks an integration as warning when enabled but incomplete', async () => {
    const complete = {
      ...secureEnv,
      MERCADOPAGO_ENABLED: true,
      MERCADOPAGO_CLIENT_ID: 'id',
      MERCADOPAGO_CLIENT_SECRET: 'secret',
      MERCADOPAGO_OAUTH_REDIRECT_URI: 'https://api.test/cb',
      MERCADOPAGO_WEBHOOK_URL: 'https://api.test/wh',
      MERCADOPAGO_WEBHOOK_SECRET: 'whsec',
      PAYMENTS_OAUTH_UI_RETURN_URL: 'https://ui.test/admin/payments',
      PAYMENTS_ENCRYPTION_KEY: 'k'.repeat(44),
      FIREBASE_PROJECT_ID: 'p',
    };
    const full = await build(complete).getStatus();
    const partial = await build({
      ...complete,
      MERCADOPAGO_WEBHOOK_SECRET: undefined,
    }).getStatus();

    expect(levelOf(full.checks, 'payments.mercadoPago')).toBe('ok');
    expect(levelOf(partial.checks, 'payments.mercadoPago')).toBe('warning');
    expect(levelOf(full.checks, 'push.firebase')).toBe('warning');
    expect(levelOf(full.checks, 'payments.encryptionKey')).toBe('ok');
    expect(levelOf(full.checks, 'printing.pairingSecret')).toBe('ok');
  });
});
