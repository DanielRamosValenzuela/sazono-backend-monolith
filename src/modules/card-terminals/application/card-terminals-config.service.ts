import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CardTerminalAdapter } from '@prisma/client';

@Injectable()
export class CardTerminalsConfigService {
  constructor(private readonly config: ConfigService) {}

  get workerEnabled(): boolean {
    if (this.config.get<string>('NODE_ENV') === 'test') {
      return false;
    }

    return this.config.get<boolean>('CARD_TERMINAL_WORKER_ENABLED') ?? true;
  }

  get intervalMs(): number {
    return this.config.get<number>('CARD_TERMINAL_WORKER_INTERVAL_MS') ?? 4000;
  }

  get idleIntervalMs(): number {
    return this.config.get<number>('CARD_TERMINAL_IDLE_INTERVAL_MS') ?? 20000;
  }

  get chargeTimeoutMs(): number {
    return (
      (this.config.get<number>('CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS') ?? 120) *
      1000
    );
  }

  get allowSimulated(): boolean {
    return this.config.get<boolean>('CARD_TERMINALS_ALLOW_SIMULATED') ?? true;
  }

  assertAdapterAllowed(adapter: CardTerminalAdapter): void {
    if (adapter === CardTerminalAdapter.SIMULATED && !this.allowSimulated) {
      throw new BadRequestException({
        message:
          'Los terminales simulados no están permitidos en este entorno.',
        code: 'SIMULATED_TERMINALS_DISABLED',
      });
    }
  }

  get unsentGraceMs(): number {
    return 60_000;
  }

  get batchSize(): number {
    return 20;
  }
}
