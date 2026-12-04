import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { AdaptiveLoop } from '../../../common/scheduling/adaptive-loop';
import { CardTerminalsConfigService } from '../application/card-terminals-config.service';
import { TerminalChargeReconcilerService } from '../application/terminal-charge-reconciler.service';
import { cardTerminalActivity } from '../domain/card-terminal-activity';

export const CARD_TERMINALS_BUSY_HOLD_MS = 30_000;

@Injectable()
export class CardTerminalsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CardTerminalsScheduler.name);
  private loop: AdaptiveLoop | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly reconciler: TerminalChargeReconcilerService,
    private readonly config: CardTerminalsConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.workerEnabled) {
      return;
    }

    const loop = new AdaptiveLoop({
      run: async () => (await this.reconciler.runOnce()) > 0,
      busyMs: this.config.intervalMs,
      idleMs: this.config.idleIntervalMs,
      holdMs: CARD_TERMINALS_BUSY_HOLD_MS,
      onError: (error) => {
        this.logger.error(
          `El reconciliador de cobros con terminal fallo: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      },
    });

    this.loop = loop;
    loop.start();
    this.unsubscribe = cardTerminalActivity.on(() => {
      loop.kick();
    });
    this.logger.log(
      `Reconciliador de cobros con terminal: ritmo ocupado ${this.config.intervalMs} ms, reposo ${this.config.idleIntervalMs} ms, retencion ${CARD_TERMINALS_BUSY_HOLD_MS} ms.`,
    );
  }

  onModuleDestroy(): void {
    this.loop?.stop();
    this.loop = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
