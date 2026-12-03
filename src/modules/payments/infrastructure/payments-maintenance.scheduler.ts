import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CheckPaymentIntegrityService } from '../application/check-payment-integrity.service';
import { PurgePaymentWebhookEventsService } from '../application/purge-payment-webhook-events.service';

const JOB_NAME = 'payments-maintenance';
const INTERVAL_MS = 6 * 60 * 60 * 1000;
const INTEGRITY_WINDOW_DAYS = 2;

@Injectable()
export class PaymentsMaintenanceScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PaymentsMaintenanceScheduler.name);

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly checkPaymentIntegrityService: CheckPaymentIntegrityService,
    private readonly purgePaymentWebhookEventsService: PurgePaymentWebhookEventsService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    if (
      this.configService.get<string>('NODE_ENV') === 'test' ||
      !(this.configService.get<boolean>('PAYMENTS_MAINTENANCE_ENABLED') ?? true)
    ) {
      return;
    }

    const interval = setInterval(() => {
      void this.run();
    }, INTERVAL_MS);
    this.schedulerRegistry.addInterval(JOB_NAME, interval);
    this.logger.log(
      `Mantenimiento de pagos programado cada ${INTERVAL_MS} ms (integridad de cobros y limpieza de webhooks).`,
    );
  }

  onModuleDestroy(): void {
    if (this.schedulerRegistry.doesExist('interval', JOB_NAME)) {
      this.schedulerRegistry.deleteInterval(JOB_NAME);
    }
  }

  async run(): Promise<void> {
    await this.checkIntegrity();
    await this.purgeWebhookEvents();
  }

  private async checkIntegrity(): Promise<void> {
    try {
      const report = await this.checkPaymentIntegrityService.execute({
        windowDays: INTEGRITY_WINDOW_DAYS,
      });

      for (const finding of report.findings) {
        if (finding.count > 0) {
          this.logger.error(
            `payment_integrity_violation: ${finding.code} count=${finding.count} sample=${finding.sampleIds.join(',')}`,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `La verificacion de integridad de cobros fallo: ${errorMessage(error)}`,
      );
    }
  }

  private async purgeWebhookEvents(): Promise<void> {
    try {
      const deleted = await this.purgePaymentWebhookEventsService.execute();

      if (deleted > 0) {
        this.logger.log(
          `Se eliminaron ${deleted} eventos de webhook de pago vencidos.`,
        );
      }
    } catch (error) {
      this.logger.error(
        `La limpieza de eventos de webhook de pago fallo: ${errorMessage(error)}`,
      );
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'error desconocido';
}
