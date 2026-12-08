import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { EmailWorkerService } from '../application/email-worker.service';
import { MailConfigService } from '../application/mail-config.service';

export const MAIL_WORKER_JOB_NAME = 'mail-worker';

@Injectable()
export class MailScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailScheduler.name);
  private running = false;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly worker: EmailWorkerService,
    private readonly config: MailConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.workerScheduled) {
      return;
    }

    const interval = setInterval(() => {
      void this.tick();
    }, this.config.intervalMs);
    this.schedulerRegistry.addInterval(MAIL_WORKER_JOB_NAME, interval);
    this.logger.log(
      `Worker de correo programado cada ${this.config.intervalMs} ms (lote ${this.config.batchSize}).`,
    );
  }

  onModuleDestroy(): void {
    if (this.schedulerRegistry.doesExist('interval', MAIL_WORKER_JOB_NAME)) {
      this.schedulerRegistry.deleteInterval(MAIL_WORKER_JOB_NAME);
    }
  }

  kick(): void {
    if (!this.config.workerEnabled) {
      return;
    }

    setImmediate(() => {
      void this.tick();
    });
  }

  async tick(): Promise<void> {
    if (this.running || !this.config.workerEnabled) {
      return;
    }

    this.running = true;

    try {
      await this.worker.runOnce();
    } catch (error) {
      this.logger.error(
        `El worker de correo falló (${error instanceof Error ? error.name : 'error desconocido'}).`,
      );
    } finally {
      this.running = false;
    }
  }
}
