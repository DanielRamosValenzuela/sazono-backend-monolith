import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AutoDeliverReadyOrdersService } from '../application/auto-deliver-ready-orders.service';
import { AUTO_DELIVER_SWEEP_INTERVAL_MS } from '../domain/auto-delivery';

const AUTO_DELIVER_JOB_NAME = 'ready-orders-auto-deliver';

@Injectable()
export class AutoDeliverReadyOrdersScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AutoDeliverReadyOrdersScheduler.name);
  private running = false;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly autoDeliverReadyOrdersService: AutoDeliverReadyOrdersService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    if (!(
      this.configService.get<boolean>('READY_ORDERS_AUTO_DELIVER_ENABLED') ??
      true
    )) {
      return;
    }

    const interval = setInterval(() => {
      void this.run();
    }, AUTO_DELIVER_SWEEP_INTERVAL_MS);
    this.schedulerRegistry.addInterval(AUTO_DELIVER_JOB_NAME, interval);
  }

  onModuleDestroy(): void {
    if (this.schedulerRegistry.doesExist('interval', AUTO_DELIVER_JOB_NAME)) {
      this.schedulerRegistry.deleteInterval(AUTO_DELIVER_JOB_NAME);
    }
  }

  private async run(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      const delivered = await this.autoDeliverReadyOrdersService.execute();

      if (delivered > 0) {
        this.logger.log(`Se entregaron automaticamente ${delivered} ordenes.`);
      }
    } catch (error) {
      this.logger.error(
        `El job de auto-entrega de ordenes fallo: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    } finally {
      this.running = false;
    }
  }
}
