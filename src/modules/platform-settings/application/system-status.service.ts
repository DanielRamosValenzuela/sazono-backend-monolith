import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailOutboxStatus, PlatformAdminStatus } from '@prisma/client';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { MailConfigService } from '../../mail/application/mail-config.service';
import { PlatformSettingsService } from './platform-settings.service';

export type StatusLevel = 'ok' | 'warning' | 'off';
export type StatusGroup =
  'mail' | 'security' | 'payments' | 'push' | 'printing';
export type StatusDetail = Record<string, string | number | boolean | null>;

export type StatusCheck = {
  id: string;
  group: StatusGroup;
  level: StatusLevel;
  detail?: StatusDetail;
};

export type SystemStatusResponse = {
  generatedAt: string;
  nodeEnv: string;
  checks: StatusCheck[];
};

const MIN_SECRET_LENGTH = 32;
const MERCADOPAGO_REQUIRED = [
  'MERCADOPAGO_CLIENT_ID',
  'MERCADOPAGO_CLIENT_SECRET',
  'MERCADOPAGO_OAUTH_REDIRECT_URI',
  'MERCADOPAGO_WEBHOOK_URL',
  'MERCADOPAGO_WEBHOOK_SECRET',
  'PAYMENTS_OAUTH_UI_RETURN_URL',
  'PAYMENTS_ENCRYPTION_KEY',
];
const TRANSBANK_REQUIRED = [
  'TRANSBANK_MALL_COMMERCE_CODE',
  'TRANSBANK_API_KEY',
  'TRANSBANK_RETURN_URL',
];
const FIREBASE_REQUIRED = [
  'FIREBASE_PROJECT_ID',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
];

function level(ok: boolean, otherwise: StatusLevel = 'off'): StatusLevel {
  return ok ? 'ok' : otherwise;
}

@Injectable()
export class SystemStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mailConfig: MailConfigService,
    private readonly settings: PlatformSettingsService,
  ) {}

  async getStatus(): Promise<SystemStatusResponse> {
    const nodeEnv = this.config.get<string>('NODE_ENV') ?? 'development';
    const [outbox, recipients] = await Promise.all([
      this.outbox(),
      this.leadRecipients(),
    ]);

    return {
      generatedAt: new Date().toISOString(),
      nodeEnv,
      checks: [
        ...this.mailChecks(),
        outbox,
        recipients,
        ...this.securityChecks(nodeEnv),
        ...this.paymentChecks(),
        this.group(FIREBASE_REQUIRED, 'push.firebase', 'push'),
        {
          id: 'printing.pairingSecret',
          group: 'printing',
          level: level(
            this.has('PRINTING_PAIRING_SECRET') &&
              this.config.get<string>('PRINTING_PAIRING_SECRET') !==
                this.config.get<string>('PAYMENTS_ENCRYPTION_KEY'),
            'warning',
          ),
        },
      ],
    };
  }

  private has(name: string): boolean {
    const value = this.config.get<unknown>(name);

    return typeof value === 'string' && value.trim().length > 0;
  }

  private group(
    names: string[],
    id: string,
    group: StatusGroup,
    enabledFlag?: string,
  ): StatusCheck {
    const present = names.filter((name) => this.has(name)).length;
    const enabled = enabledFlag
      ? this.config.get<boolean>(enabledFlag) === true
      : present > 0;

    if (!enabled) {
      return { id, group, level: 'off' };
    }

    return { id, group, level: present === names.length ? 'ok' : 'warning' };
  }

  private mailChecks(): StatusCheck[] {
    const { mailConfig, settings } = this;
    const enabled = mailConfig.enabled;
    const workerFlag = this.config.get<boolean>('MAIL_WORKER_ENABLED') ?? true;

    return [
      {
        id: 'mail.apiKey',
        group: 'mail',
        level: level(Boolean(mailConfig.apiKey)),
      },
      {
        id: 'mail.from',
        group: 'mail',
        level: level(Boolean(mailConfig.from)),
        detail: { source: settings.sourceOf('mail.from') },
      },
      {
        id: 'mail.uiPublicUrl',
        group: 'mail',
        level: level(Boolean(mailConfig.uiPublicUrl)),
      },
      { id: 'mail.enabled', group: 'mail', level: level(enabled) },
      {
        id: 'mail.worker',
        group: 'mail',
        level: enabled ? level(workerFlag, 'warning') : 'off',
      },
    ];
  }

  private async outbox(): Promise<StatusCheck> {
    if (!this.mailConfig.enabled) {
      return { id: 'mail.outbox', group: 'mail', level: 'off' };
    }

    try {
      const [pending, failed] = await Promise.all([
        this.prisma.emailOutbox.count({
          where: { status: EmailOutboxStatus.PENDING },
        }),
        this.prisma.emailOutbox.count({
          where: { status: EmailOutboxStatus.FAILED },
        }),
      ]);

      return {
        id: 'mail.outbox',
        group: 'mail',
        level: failed > 0 ? 'warning' : 'ok',
        detail: { pending: pending ?? 0, failed: failed ?? 0 },
      };
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }

      return {
        id: 'mail.outbox',
        group: 'mail',
        level: 'warning',
        detail: { tableMissing: true },
      };
    }
  }

  private async leadRecipients(): Promise<StatusCheck> {
    const configured = this.mailConfig.leadNotifyEmails;

    if (configured.length > 0) {
      return {
        id: 'mail.leadRecipients',
        group: 'mail',
        level: 'ok',
        detail: {
          source: this.settings.sourceOf('mail.leadNotifyEmails'),
          count: configured.length,
        },
      };
    }

    const admins = await this.prisma.platformAdmin.count({
      where: { status: PlatformAdminStatus.ACTIVE },
    });

    return {
      id: 'mail.leadRecipients',
      group: 'mail',
      level: admins > 0 ? 'ok' : 'warning',
      detail: { source: 'admins', count: admins ?? 0 },
    };
  }

  private securityChecks(nodeEnv: string): StatusCheck[] {
    const secrets = [
      this.config.get<string>('JWT_ACCESS_TOKEN_SECRET') ?? '',
      this.config.get<string>('JWT_REFRESH_TOKEN_SECRET') ?? '',
    ];
    const strong = secrets.every(
      (secret) =>
        secret.length >= MIN_SECRET_LENGTH &&
        !secret.toLowerCase().startsWith('change-me'),
    );

    return [
      {
        id: 'security.production',
        group: 'security',
        level: nodeEnv === 'production' ? 'ok' : 'warning',
        detail: { nodeEnv },
      },
      {
        id: 'security.jwtSecrets',
        group: 'security',
        level: strong ? 'ok' : 'warning',
      },
      {
        id: 'security.proxySecret',
        group: 'security',
        level: level(this.has('PROXY_SHARED_SECRET'), 'warning'),
      },
      {
        id: 'security.swagger',
        group: 'security',
        level:
          nodeEnv === 'production' &&
          this.config.get<boolean>('SWAGGER_ENABLED') === true
            ? 'warning'
            : 'ok',
      },
      {
        id: 'security.qrGateway',
        group: 'security',
        level:
          this.config.get<boolean>('PAYMENTS_QR_GATEWAY_REQUIRED') === false
            ? 'warning'
            : 'ok',
      },
      {
        id: 'security.simulatedTerminals',
        group: 'security',
        level:
          this.config.get<boolean>('CARD_TERMINALS_ALLOW_SIMULATED') === true
            ? 'warning'
            : 'ok',
      },
      {
        id: 'security.pointTestToken',
        group: 'security',
        level: this.has('MERCADOPAGO_POINT_TEST_ACCESS_TOKEN')
          ? 'warning'
          : 'ok',
      },
    ];
  }

  private paymentChecks(): StatusCheck[] {
    return [
      {
        id: 'payments.encryptionKey',
        group: 'payments',
        level: level(this.has('PAYMENTS_ENCRYPTION_KEY')),
      },
      this.group(
        MERCADOPAGO_REQUIRED,
        'payments.mercadoPago',
        'payments',
        'MERCADOPAGO_ENABLED',
      ),
      this.group(
        TRANSBANK_REQUIRED,
        'payments.transbank',
        'payments',
        'TRANSBANK_ENABLED',
      ),
    ];
  }
}
