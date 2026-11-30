import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { POLLABLE_CHARGE_STATUSES } from '../domain/terminal-charge-state';
import { AdvanceTerminalChargeService } from './advance-terminal-charge.service';
import { CardTerminalsConfigService } from './card-terminals-config.service';

@Injectable()
export class TerminalChargeReconcilerService {
  private readonly logger = new Logger(TerminalChargeReconcilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly advance: AdvanceTerminalChargeService,
    private readonly config: CardTerminalsConfigService,
  ) {}

  async runOnce(): Promise<number> {
    const charges = await this.prisma.terminalCharge.findMany({
      where: { status: { in: POLLABLE_CHARGE_STATUSES } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: this.config.batchSize,
    });

    for (const charge of charges) {
      try {
        await this.advance.advance(charge.id);
      } catch (error) {
        this.logger.error(
          `No se pudo avanzar el cobro ${charge.id}: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      }
    }

    return charges.length;
  }
}
