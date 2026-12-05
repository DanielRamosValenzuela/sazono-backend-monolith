import { Injectable, Logger } from '@nestjs/common';
import { IntervalGate } from '../../../common/scheduling/interval-gate';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { isEmailAddress } from '../../../common/validation/email-address';
import { MailScheduler } from '../infrastructure/mail.scheduler';
import type {
  EnqueueEmailInput,
  EnqueueEmailResult,
  MailOutboxClient,
} from '../mail.types';
import { MailConfigService } from './mail-config.service';

const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly warnings = new IntervalGate(HOUR_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: MailConfigService,
    private readonly scheduler: MailScheduler,
  ) {}

  get enabled(): boolean {
    return this.config.enabled;
  }

  async enqueue(
    input: EnqueueEmailInput,
    client?: MailOutboxClient,
  ): Promise<EnqueueEmailResult> {
    if (!this.enabled) {
      return { queued: false, reason: 'DISABLED' };
    }

    const to = input.to.trim().toLowerCase();

    if (!isEmailAddress(to)) {
      return { queued: false, reason: 'INVALID_ADDRESS' };
    }

    try {
      const result = await (client ?? this.prisma).emailOutbox.createMany({
        data: [
          {
            template: input.template,
            locale: input.locale,
            toAddress: to,
            payload: input.payload,
            dedupeKey: input.dedupeKey ?? null,
            expiresAt: input.expiresAt ?? null,
          },
        ],
        skipDuplicates: true,
      });

      if (result.count === 0) {
        return { queued: false, reason: 'DUPLICATE' };
      }
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }

      if (this.warnings.allow('table-missing')) {
        this.logger.warn(
          'La bandeja de correo no existe en la base de datos: aplica la migración antes de configurar el proveedor.',
        );
      }

      return { queued: false, reason: 'TABLE_MISSING' };
    }

    if (!client) {
      this.kick();
    }

    return { queued: true };
  }

  kick(): void {
    this.scheduler.kick();
  }
}
