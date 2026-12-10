import type { Prisma } from '@prisma/client';

export type EmailTemplateKey =
  'LEAD_NOTIFICATION' | 'PASSWORD_RESET' | 'PLATFORM_PASSWORD_RESET_NOTICE';

export type EmailLocale = 'es' | 'en';

export type EnqueueEmailInput = {
  template: EmailTemplateKey;
  to: string;
  locale: EmailLocale;
  payload: Record<string, string | number | null>;
  dedupeKey?: string;
  expiresAt?: Date;
};

export type EnqueueEmailResult = {
  queued: boolean;
  reason?: 'DISABLED' | 'INVALID_ADDRESS' | 'DUPLICATE' | 'TABLE_MISSING';
};

export type MailOutboxClient = Pick<Prisma.TransactionClient, 'emailOutbox'>;
