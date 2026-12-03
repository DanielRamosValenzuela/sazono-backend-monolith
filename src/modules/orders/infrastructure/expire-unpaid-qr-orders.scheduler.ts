import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import {
  ExpireUnpaidQrOrdersService,
  QR_UNPAID_SWEEP_INTERVAL_MS,
} from '../application/expire-unpaid-qr-orders.service';

const EXPIRE_UNPAID_QR_ORDERS_JOB_NAME = 'qr-unpaid-orders-expire';

@Injectable()
export class ExpireUnpaidQrOrdersScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ExpireUnpaidQrOrdersScheduler.name);

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly expireUnpaidQrOrdersService: ExpireUnpaidQrOrdersService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    if (!(
      this.configService.get<boolean>('QR_UNPAID_ORDERS_EXPIRE_ENABLED') ?? true
    )) {
      return;
    }

    const interval = setInterval(() => {
      void this.run();
    }, QR_UNPAID_SWEEP_INTERVAL_MS);
    this.schedulerRegistry.addInterval(
      EXPIRE_UNPAID_QR_ORDERS_JOB_NAME,
      interval,
    );
  }

  onModuleDestroy(): void {
    if (
      this.schedulerRegistry.doesExist(
        'interval',
        EXPIRE_UNPAID_QR_ORDERS_JOB_NAME,
      )
    ) {
      this.schedulerRegistry.deleteInterval(EXPIRE_UNPAID_QR_ORDERS_JOB_NAME);
    }
  }

  private async run(): Promise<void> {
    try {
      const expired = await this.expireUnpaidQrOrdersService.execute();

      if (expired > 0) {
        this.logger.log(
          `Se cancelaron ${expired} pedidos QR sin pagar que expiraron.`,
        );
      }
    } catch (error) {
      this.logger.error(
        `El job de pedidos QR sin pagar fallo: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
