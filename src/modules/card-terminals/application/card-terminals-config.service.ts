import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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

  get chargeTimeoutMs(): number {
    return (
      (this.config.get<number>('CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS') ?? 120) *
      1000
    );
  }

  get unsentGraceMs(): number {
    return 60_000;
  }

  get batchSize(): number {
    return 20;
  }
}
