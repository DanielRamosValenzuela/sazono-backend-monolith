import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { CreateLeadService } from './application/create-lead.service';
import { LeadNotificationService } from './application/lead-notification.service';
import { ListLeadsService } from './application/list-leads.service';
import { UpdateLeadStatusService } from './application/update-lead-status.service';
import { LeadsController } from './presentation/http/leads.controller';

@Module({
  imports: [AuthModule, MailModule],
  controllers: [LeadsController],
  providers: [
    CreateLeadService,
    LeadNotificationService,
    ListLeadsService,
    UpdateLeadStatusService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class LeadsModule {}
