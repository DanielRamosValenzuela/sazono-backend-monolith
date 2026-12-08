import { Inject, Injectable, Logger } from '@nestjs/common';
import { PlatformAdminStatus, type LeadIntent } from '@prisma/client';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { IntervalGate } from '../../../common/scheduling/interval-gate';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import { MailConfigService } from '../../mail/application/mail-config.service';
import { MailService } from '../../mail/application/mail.service';
import { LEAD_NOTIFY_MAX_EMAILS } from '../../platform-settings/application/settings-registry';

export const LEAD_MAX_PER_HOUR = 10;
export const LEAD_MAX_PER_DAY = 30;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_RECIPIENTS = LEAD_NOTIFY_MAX_EMAILS;
const MAX_MESSAGE_LENGTH = 1000;
const RECENT_NOTICES_READ_LIMIT = 200;

export type NotifiableLead = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  businessName: string | null;
  intent: LeadIntent;
  message: string | null;
};

@Injectable()
export class LeadNotificationService {
  private readonly logger = new Logger(LeadNotificationService.name);
  private readonly warnings = new IntervalGate(HOUR_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly mailConfig: MailConfigService,
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProvider,
  ) {}

  async notify(lead: NotifiableLead): Promise<void> {
    if (!this.mail.enabled) {
      return;
    }

    try {
      const recipients = await this.resolveRecipients();

      if (recipients.length === 0) {
        this.warn('no-recipients', 'Nuevo lead sin destinatarios de aviso.');
        return;
      }

      const allowed = await this.withinLimits(recipients);
      const now = Date.now();

      for (const to of allowed) {
        await this.mail.enqueue({
          template: 'LEAD_NOTIFICATION',
          to,
          locale: 'es',
          payload: {
            leadId: lead.id,
            name: lead.name,
            email: lead.email,
            phone: lead.phone,
            businessName: lead.businessName,
            intent: lead.intent,
            message: lead.message?.slice(0, MAX_MESSAGE_LENGTH) ?? null,
            adminUrl: `${this.mailConfig.uiPublicUrl}/es/admin/leads`,
          },
          dedupeKey: `lead:${lead.id}:${to}`,
          expiresAt: new Date(now + DAY_MS),
        });
      }
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }

      this.warn(
        'table-missing',
        'La bandeja de correo no existe en la base de datos: aplica la migración.',
      );
    }
  }

  private async resolveRecipients(): Promise<string[]> {
    const configured = this.mailConfig.leadNotifyEmails.slice(
      0,
      MAX_RECIPIENTS,
    );

    if (configured.length > 0) {
      return configured;
    }

    const admins = await this.prisma.platformAdmin.findMany({
      where: { status: PlatformAdminStatus.ACTIVE },
      select: { authUserId: true },
      take: MAX_RECIPIENTS,
    });

    if (admins.length === 0) {
      return [];
    }

    const identities = await this.authProvider.getUsersByIds(
      admins.map((admin) => admin.authUserId),
    );

    return [
      ...new Set(
        identities
          .map((identity) => identity.email?.trim().toLowerCase() ?? '')
          .filter((address) => address.length > 0),
      ),
    ];
  }

  private async withinLimits(recipients: string[]): Promise<string[]> {
    const now = Date.now();
    const recent = await this.prisma.emailOutbox.findMany({
      where: {
        template: 'LEAD_NOTIFICATION',
        toAddress: { in: recipients },
        createdAt: { gte: new Date(now - DAY_MS) },
      },
      select: { toAddress: true, createdAt: true },
      take: RECENT_NOTICES_READ_LIMIT,
    });
    const hourStart = now - HOUR_MS;

    return recipients.filter((to) => {
      const own = recent.filter((row) => row.toAddress === to);
      const lastHour = own.filter(
        (row) => row.createdAt.getTime() >= hourStart,
      ).length;

      if (lastHour >= LEAD_MAX_PER_HOUR || own.length >= LEAD_MAX_PER_DAY) {
        this.warn(
          `limit:${to}`,
          'Se omitió un aviso de lead por el tope de correos por destinatario.',
        );
        return false;
      }

      return true;
    });
  }

  private warn(key: string, message: string): void {
    if (this.warnings.allow(key)) {
      this.logger.warn(message);
    }
  }
}
