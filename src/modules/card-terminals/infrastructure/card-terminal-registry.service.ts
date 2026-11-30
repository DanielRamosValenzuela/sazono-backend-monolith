import { Inject, Injectable, NotImplementedException } from '@nestjs/common';
import type { CardTerminalAdapter } from '@prisma/client';
import {
  CARD_TERMINAL_ADAPTERS,
  type CardTerminalPort,
} from '../application/ports/card-terminal.port';

@Injectable()
export class CardTerminalRegistry {
  private readonly byAdapter = new Map<CardTerminalAdapter, CardTerminalPort>();

  constructor(@Inject(CARD_TERMINAL_ADAPTERS) adapters: CardTerminalPort[]) {
    for (const adapter of adapters) {
      this.byAdapter.set(adapter.adapter, adapter);
    }
  }

  get(adapter: CardTerminalAdapter): CardTerminalPort {
    const found = this.byAdapter.get(adapter);

    if (!found) {
      throw new NotImplementedException(
        `El adaptador de terminal ${adapter} no esta disponible.`,
      );
    }

    return found;
  }
}
