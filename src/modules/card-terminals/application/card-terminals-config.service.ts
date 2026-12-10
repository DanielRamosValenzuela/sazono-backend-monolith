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

  get testModeAllowed(): boolean {
    return this.config.get<string>('NODE_ENV') !== 'production';
  }

  assertTestModeAllowed(testMode: unknown): void {
    if (testMode === true && !this.testModeAllowed) {
      throw new BadRequestException({
        message:
          'El modo de prueba de los terminales de tarjeta no está permitido en producción.',
        code: 'TERMINAL_TEST_MODE_DISABLED',
      });
    }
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
