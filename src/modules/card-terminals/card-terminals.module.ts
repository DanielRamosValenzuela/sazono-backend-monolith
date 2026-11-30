import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { FinalizePaymentService } from '../payments/application/finalize-payment.service';
import { AdvanceTerminalChargeService } from './application/advance-terminal-charge.service';
import { CardTerminalsConfigService } from './application/card-terminals-config.service';
import { CardTerminalsService } from './application/card-terminals.service';
import { CARD_TERMINAL_ADAPTERS } from './application/ports/card-terminal.port';
import { TerminalChargeReconcilerService } from './application/terminal-charge-reconciler.service';
import { TerminalChargesService } from './application/terminal-charges.service';
import { CardTerminalRegistry } from './infrastructure/card-terminal-registry.service';
import { CardTerminalsScheduler } from './infrastructure/card-terminals.scheduler';
import { SimulatedCardTerminalAdapter } from './infrastructure/simulated-card-terminal.adapter';
import {
  CardTerminalsController,
  TerminalChargesController,
} from './presentation/http/card-terminals.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [CardTerminalsController, TerminalChargesController],
  providers: [
    FinalizePaymentService,
    CardTerminalsConfigService,
    SimulatedCardTerminalAdapter,
    {
      provide: CARD_TERMINAL_ADAPTERS,
      useFactory: (simulated: SimulatedCardTerminalAdapter) => [simulated],
      inject: [SimulatedCardTerminalAdapter],
    },
    CardTerminalRegistry,
    CardTerminalsService,
    AdvanceTerminalChargeService,
    TerminalChargesService,
    TerminalChargeReconcilerService,
    CardTerminalsScheduler,
  ],
})
export class CardTerminalsModule {}
