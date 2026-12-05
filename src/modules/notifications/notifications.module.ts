import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { BranchPulseHub } from './application/branch-pulse.hub';
import { BranchPulseListener } from './application/branch-pulse.listener';
import { CreateStaffAlertService } from './application/create-staff-alert.service';
import { DeviceTokenSoundService } from './application/device-token-sound.service';
import { ListStaffAlertsService } from './application/list-staff-alerts.service';
import { OrderCreatedListener } from './application/order-created.listener';
import { PushNotificationService } from './application/push-notification.service';
import { RegisterDeviceTokenService } from './application/register-device-token.service';
import { StaffAlertPushListener } from './application/staff-alert-push.listener';
import { StaffAlertsAvailabilityService } from './application/staff-alerts-availability.service';
import { StationTicketReadyListener } from './application/station-ticket-ready.listener';
import { StationTicketReportedListener } from './application/station-ticket-reported.listener';
import { TableAssistanceListener } from './application/table-assistance.listener';
import { UnregisterDeviceTokenService } from './application/unregister-device-token.service';
import { WaitBranchPulseService } from './application/wait-branch-pulse.service';
import { BranchPulseController } from './presentation/http/branch-pulse.controller';
import { DeviceTokensController } from './presentation/http/device-tokens.controller';
import { StaffAlertsController } from './presentation/http/staff-alerts.controller';

@Module({
  imports: [AuthModule],
  controllers: [
    DeviceTokensController,
    BranchPulseController,
    StaffAlertsController,
  ],
  providers: [
    PushNotificationService,
    RegisterDeviceTokenService,
    DeviceTokenSoundService,
    UnregisterDeviceTokenService,
    OrderCreatedListener,
    StationTicketReadyListener,
    StationTicketReportedListener,
    TableAssistanceListener,
    BranchPulseHub,
    BranchPulseListener,
    WaitBranchPulseService,
    StaffAlertsAvailabilityService,
    CreateStaffAlertService,
    ListStaffAlertsService,
    StaffAlertPushListener,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
  exports: [PushNotificationService, BranchPulseHub],
})
export class NotificationsModule {}
