import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { ListStationTicketsService } from './application/list-station-tickets.service';
import { ReportStationTicketService } from './application/report-station-ticket.service';
import { UpdateStationTicketStatusService } from './application/update-station-ticket-status.service';
import { KitchenController } from './presentation/http/kitchen.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [KitchenController],
  providers: [
    ListStationTicketsService,
    UpdateStationTicketStatusService,
    ReportStationTicketService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class KitchenModule {}
