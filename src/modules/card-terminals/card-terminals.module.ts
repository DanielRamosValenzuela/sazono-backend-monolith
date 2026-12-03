import { Module } from '@nestjs/common';
import { ApprovalPinService } from '../../common/approval/approval-pin.service';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { PaymentsModule } from '../payments/payments.module';
import { FinalizePaymentService } from '../payments/application/finalize-payment.service';
import { AdvanceTerminalChargeService } from './application/advance-terminal-charge.service';
import { CardTerminalsConfigService } from './application/card-terminals-config.service';
import { CardTerminalsService } from './application/card-terminals.service';
import { CARD_TERMINAL_ADAPTERS } from './application/ports/card-terminal.port';
import { TerminalChargeReconcilerService } from './application/terminal-charge-reconciler.service';
import { TerminalChargesService } from './application/terminal-charges.service';
import { CardTerminalRegistry } from './infrastructure/card-terminal-registry.service';
import { CardTerminalsScheduler } from './infrastructure/card-terminals.scheduler';
import { MercadoPagoPointAdapter } from './infrastructure/mercado-pago-point.adapter';
import { SimulatedCardTerminalAdapter } from './infrastructure/simulated-card-terminal.adapter';
import {
  CardTerminalsController,
  TerminalChargesController,
} from './presentation/http/card-terminals.controller';

@Module({
  imports: [AuthModule, AuditModule, PaymentsModule],
  controllers: [CardTerminalsController, TerminalChargesController],
  providers: [
    ApprovalPinService,
    FinalizePaymentService,
    CardTerminalsConfigService,
    SimulatedCardTerminalAdapter,
    MercadoPagoPointAdapter,
    {
      provide: CARD_TERMINAL_ADAPTERS,
      useFactory: (
        simulated: SimulatedCardTerminalAdapter,
        point: MercadoPagoPointAdapter,
      ) => [simulated, point],
      inject: [SimulatedCardTerminalAdapter, MercadoPagoPointAdapter],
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
