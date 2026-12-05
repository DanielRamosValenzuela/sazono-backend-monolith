import { Inject, Injectable, Logger } from '@nestjs/common';
import { EmailOutboxStatus, Prisma } from '@prisma/client';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { IntervalGate } from '../../../common/scheduling/interval-gate';
import { computeBackoffMs } from '../../tax-documents/domain/retry-policy';
import { renderEmail } from '../domain/email-templates';
import type { EmailLocale } from '../mail.types';
import { MailConfigService } from './mail-config.service';
import {
  MAIL_TRANSPORT,
  MailSendError,
  type MailTransport,
} from './ports/mail-transport.port';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RETENTION_MS = 30 * DAY_MS;
const STALE_PENDING_MS = DAY_MS;
const MAX_ERROR_LENGTH = 300;
const ALERT_CODES = new Set([
  'MAIL_AUTH_FAILED',
  'MAIL_DOMAIN_NOT_VERIFIED',
  'MAIL_QUOTA_DAILY',
  'MAIL_QUOTA_MONTHLY',
]);

type ClaimedEmail = {
  id: string;
  template: string;
  locale: string;
  toAddress: string;
  payload: Prisma.JsonValue;
  attempts: number;
  expiresAt: Date | null;
};

type Outcome = 'sent' | 'failed' | 'retried';

export type EmailWorkerRunResult = {
  claimed: number;
  sent: number;
  failed: number;
  retried: number;
};

function formatError(code: string, message: string): string {
  return `[${code}] ${message}`.slice(0, MAX_ERROR_LENGTH);
}

function asPayload(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

@Injectable()
export class EmailWorkerService {
  private readonly logger = new Logger(EmailWorkerService.name);
  private readonly warnings = new IntervalGate(HOUR_MS);
  private readonly maintenanceGate = new IntervalGate(HOUR_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: MailConfigService,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
  ) {}

  async runOnce(): Promise<EmailWorkerRunResult> {
    const result: EmailWorkerRunResult = {
      claimed: 0,
      sent: 0,
      failed: 0,
      retried: 0,
    };
    let rows: ClaimedEmail[];

    try {
      rows = await this.claim();
    } catch (error) {
      if (this.warnMissingTable(error)) {
        return result;
      }

      throw error;
    }

    result.claimed = rows.length;

    for (const row of rows) {
      try {
        result[await this.processRow(row)] += 1;
      } catch (error) {
        this.logger.error(
          `Fallo inesperado procesando el correo ${row.id} (${row.template}): ${
            error instanceof Error ? error.name : 'error desconocido'
          }.`,
        );
      }
    }

    await this.maintain();

    return result;
  }

  async claim(): Promise<ClaimedEmail[]> {
    return this.prisma.$queryRaw<ClaimedEmail[]>(Prisma.sql`
      WITH due AS (
        SELECT id
        FROM email_outbox
        WHERE status = 'PENDING'
          AND next_attempt_at <= now()
        ORDER BY next_attempt_at ASC
        LIMIT ${this.config.batchSize}::int
        FOR UPDATE SKIP LOCKED
      )
      UPDATE email_outbox e
      SET next_attempt_at = now() + make_interval(secs => ${this.config.leaseSeconds}::double precision),
          last_attempt_at = now(),
          attempts = e.attempts + 1,
          updated_at = now()
      FROM due
      WHERE e.id = due.id
      RETURNING e.id, e.template, e.locale, e.to_address AS "toAddress", e.payload, e.attempts, e.expires_at AS "expiresAt"
    `);
  }

  private async processRow(row: ClaimedEmail): Promise<Outcome> {
    if (row.attempts > this.config.maxAttempts) {
      return this.fail(row, 'MAX_ATTEMPTS', 'Se superó el máximo de intentos.');
    }

    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
      return this.fail(row, 'EXPIRED', 'El correo venció antes de enviarse.');
    }

    let rendered: ReturnType<typeof renderEmail>;

    try {
      rendered = renderEmail(
        row.template,
        (row.locale === 'en' ? 'en' : 'es') satisfies EmailLocale,
        asPayload(row.payload),
      );
    } catch {
      return this.fail(
        row,
        'RENDER_FAILED',
        'No se pudo armar el contenido del correo.',
      );
    }

    let providerMessageId: string | null;

    try {
      ({ providerMessageId } = await this.transport.send(
        { to: row.toAddress, ...rendered },
        row.id,
      ));
    } catch (error) {
      const failure =
        error instanceof MailSendError
          ? error
          : new MailSendError(
              'MAIL_UNEXPECTED',
              'Error inesperado al enviar el correo.',
              true,
            );

      this.alert(failure.code);

      if (!failure.retryable || row.attempts >= this.config.maxAttempts) {
        return this.fail(row, failure.code, failure.message);
      }

      return this.retry(row, failure);
    }

    const marked = await this.prisma.emailOutbox.updateMany({
      where: { id: row.id, status: EmailOutboxStatus.PENDING },
      data: {
        status: EmailOutboxStatus.SENT,
        sentAt: new Date(),
        providerMessageId,
        lastError: null,
        payload: {},
      },
    });

    if (marked.count > 0) {
      this.logger.log(
        `Correo ${row.id} (${row.template}) enviado en el intento ${row.attempts}.`,
      );
    }

    return 'sent';
  }

  private async fail(
    row: ClaimedEmail,
    code: string,
    message: string,
  ): Promise<Outcome> {
    await this.prisma.emailOutbox.updateMany({
      where: { id: row.id, status: EmailOutboxStatus.PENDING },
      data: {
        status: EmailOutboxStatus.FAILED,
        lastError: formatError(code, message),
        payload: {},
      },
    });
    this.logger.warn(
      `Correo ${row.id} (${row.template}) fallido [${code}] tras ${row.attempts} intento(s).`,
    );

    return 'failed';
  }

  private async retry(
    row: ClaimedEmail,
    failure: MailSendError,
  ): Promise<Outcome> {
    const delayMs = Math.max(
      computeBackoffMs(row.attempts, this.config.retryBaseMs),
      failure.retryAfterMs ?? 0,
    );

    await this.prisma.emailOutbox.updateMany({
      where: { id: row.id, status: EmailOutboxStatus.PENDING },
      data: {
        nextAttemptAt: new Date(Date.now() + delayMs),
        lastError: formatError(failure.code, failure.message),
      },
    });
    this.logger.warn(
      `Correo ${row.id} (${row.template}) reprogramado [${failure.code}] en ${Math.round(delayMs / 1000)} s (intento ${row.attempts}).`,
    );

    return 'retried';
  }

  private alert(code: string): void {
    if (ALERT_CODES.has(code) && this.warnings.allow(`alert:${code}`)) {
      this.logger.error(
        `El proveedor de correo rechazó el envío [${code}]: revisa la configuración o la cuota del proveedor.`,
      );
    }
  }

  private warnMissingTable(error: unknown): boolean {
    if (!isMissingTableError(error)) {
      return false;
    }

    if (this.warnings.allow('table-missing')) {
      this.logger.warn(
        'La bandeja de correo no existe en la base de datos: aplica la migración antes de configurar el proveedor.',
      );
    }

    return true;
  }

  private async maintain(): Promise<void> {
    if (!this.maintenanceGate.allow('maintenance')) {
      return;
    }

    const now = Date.now();

    try {
      await this.prisma.emailOutbox.deleteMany({
        where: {
          status: {
            in: [EmailOutboxStatus.SENT, EmailOutboxStatus.FAILED],
          },
          createdAt: { lt: new Date(now - RETENTION_MS) },
        },
      });
      await this.prisma.emailOutbox.updateMany({
        where: {
          status: EmailOutboxStatus.PENDING,
          createdAt: { lt: new Date(now - STALE_PENDING_MS) },
        },
        data: {
          status: EmailOutboxStatus.FAILED,
          lastError: formatError(
            'STALE',
            'El correo llevaba demasiado tiempo en cola.',
          ),
          payload: {},
        },
      });
    } catch (error) {
      if (!this.warnMissingTable(error)) {
        this.logger.error(
          `No se pudo depurar la bandeja de correo (${error instanceof Error ? error.name : 'error desconocido'}).`,
        );
      }
    }
  }
}
