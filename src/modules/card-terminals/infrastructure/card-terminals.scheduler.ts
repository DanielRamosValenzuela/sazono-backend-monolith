import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CardTerminalsConfigService } from '../application/card-terminals-config.service';
import { TerminalChargeReconcilerService } from '../application/terminal-charge-reconciler.service';

export const CARD_TERMINALS_JOB_NAME = 'card-terminals-reconciler';

@Injectable()
export class CardTerminalsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CardTerminalsScheduler.name);
  private running = false;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly reconciler: TerminalChargeReconcilerService,
    private readonly config: CardTerminalsConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.workerEnabled) {
      return;
    }

    this.schedulerRegistry.addInterval(
      CARD_TERMINALS_JOB_NAME,
      setInterval(() => {
        void this.tick();
      }, this.config.intervalMs),
    );
  }

  onModuleDestroy(): void {
    if (this.schedulerRegistry.doesExist('interval', CARD_TERMINALS_JOB_NAME)) {
      this.schedulerRegistry.deleteInterval(CARD_TERMINALS_JOB_NAME);
    }
  }

  async tick(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      await this.reconciler.runOnce();
    } catch (error) {
      this.logger.error(
        `El reconciliador de cobros con terminal fallo: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    } finally {
      this.running = false;
    }
  }
}
