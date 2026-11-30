import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CardTerminalAdapter } from '@prisma/client';
import {
  type CardTerminalPort,
  type TerminalChargeRequest,
  type TerminalPollResult,
  type TerminalStartResult,
} from '../application/ports/card-terminal.port';
import {
  SIMULATED_UNREACHABLE_SUFFIX,
  simulatedCanCancel,
  simulatedOutcome,
  simulatedSuffix,
} from '../domain/simulated-outcome';

const DEFAULT_DELAY_MS = 4000;

@Injectable()
export class SimulatedCardTerminalAdapter implements CardTerminalPort {
  readonly adapter = CardTerminalAdapter.SIMULATED;

  constructor(private readonly config: ConfigService) {}

  start(request: TerminalChargeRequest): Promise<TerminalStartResult> {
    return Promise.resolve({
      providerReference: `sim-${request.chargeId}`,
    });
  }

  poll(request: TerminalChargeRequest): Promise<TerminalPollResult> {
    const delay = this.delayFor(request);
    const elapsed = request.sentAt ? Date.now() - request.sentAt.getTime() : 0;

    return Promise.resolve(
      simulatedOutcome({
        chargeId: request.chargeId,
        totalAmount: request.totalAmount,
        elapsedMs: elapsed,
        delayMs: delay,
      }),
    );
  }

  cancel(request: TerminalChargeRequest): Promise<{ cancelled: boolean }> {
    if (simulatedSuffix(request.totalAmount) === SIMULATED_UNREACHABLE_SUFFIX) {
      return Promise.reject(new Error('El terminal simulado no responde.'));
    }

    return Promise.resolve({
      cancelled: simulatedCanCancel(request.totalAmount),
    });
  }

  private delayFor(request: TerminalChargeRequest): number {
    const fromTerminal = request.terminal.config.delayMs;

    if (typeof fromTerminal === 'number' && fromTerminal >= 0) {
      return fromTerminal;
    }

    return (
      this.config.get<number>('CARD_TERMINAL_SIMULATOR_DELAY_MS') ??
      DEFAULT_DELAY_MS
    );
  }
}
