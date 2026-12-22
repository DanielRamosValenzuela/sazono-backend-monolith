import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { CashModule } from '../cash/cash.module';
import { MyTipsService } from './application/my-tips.service';
import { TipAgreementsService } from './application/tip-agreements.service';
import { TipLedgerContextService } from './application/tip-ledger-support';
import { TipSettlementsService } from './application/tip-settlements.service';
import { TipLedgerController } from './presentation/http/tip-ledger.controller';

@Module({
  imports: [AuthModule, AuditModule, CashModule],
  controllers: [TipLedgerController],
  providers: [
    TipSettlementsService,
    TipAgreementsService,
    MyTipsService,
    TipLedgerContextService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class TipLedgerModule {}
