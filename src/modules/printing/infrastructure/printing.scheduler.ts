import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AdaptiveLoop } from '../../../common/scheduling/adaptive-loop';
import { PrintReconcilerService } from '../application/print-reconciler.service';
import { PrintWakeService } from '../application/print-wake.service';
import { PrintWorkerService } from '../application/print-worker.service';
import { PrintingConfigService } from '../application/printing-config.service';
import { printActivity } from '../domain/print-activity';

export const PRINTING_RECONCILER_JOB_NAME = 'printing-reconciler';
export const PRINTING_BUSY_HOLD_MS = 60_000;

@Injectable()
export class PrintingScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrintingScheduler.name);
  private reconcilerRunning = false;
  private loop: AdaptiveLoop | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly worker: PrintWorkerService,
    private readonly reconciler: PrintReconcilerService,
    private readonly config: PrintingConfigService,
    private readonly wake: PrintWakeService,
  ) {}

  onModuleInit(): void {
    if (!this.config.workerEnabled) {
      return;
    }

    const loop = new AdaptiveLoop({
      run: () => this.tick(),
      busyMs: this.config.intervalMs,
      idleMs: this.config.idleIntervalMs,
      holdMs: PRINTING_BUSY_HOLD_MS,
      onError: (error) => {
        this.logger.error(
          `El worker de impresion fallo: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      },
    });

    this.loop = loop;
    loop.start();
    this.unsubscribe = printActivity.on((kind) => {
      if (kind === 'hold') {
        loop.hold();
      } else {
        loop.kick();
      }
    });
    this.schedulerRegistry.addInterval(
      PRINTING_RECONCILER_JOB_NAME,
      setInterval(() => {
        void this.reconcile();
      }, this.config.reconcileIntervalMs),
    );
    this.logger.log(
      `Worker de impresion: ritmo ocupado ${this.config.intervalMs} ms, reposo ${this.config.idleIntervalMs} ms, retencion ${PRINTING_BUSY_HOLD_MS} ms; reconciliador cada ${this.config.reconcileIntervalMs} ms.`,
    );
  }

  onModuleDestroy(): void {
    this.loop?.stop();
    this.loop = null;
    this.unsubscribe?.();
    this.unsubscribe = null;

    if (
      this.schedulerRegistry.doesExist('interval', PRINTING_RECONCILER_JOB_NAME)
    ) {
      this.schedulerRegistry.deleteInterval(PRINTING_RECONCILER_JOB_NAME);
    }
  }

  async tick(): Promise<boolean> {
    try {
      let claimed = false;

      if (await this.worker.hasServerPrinters()) {
        claimed = (await this.worker.runOnce()).claimed > 0;
      }

      const notified = await this.wake.scan();

      return claimed || notified > 0;
    } catch (error) {
      this.logger.error(
        `El worker de impresion fallo: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );

      return false;
    }
  }

  async reconcile(): Promise<void> {
    if (this.reconcilerRunning) {
      return;
    }

    this.reconcilerRunning = true;

    try {
      await this.reconciler.runOnce();
    } catch (error) {
      this.logger.error(
        `El reconciliador de impresion fallo: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    } finally {
      this.reconcilerRunning = false;
    }
  }
}
