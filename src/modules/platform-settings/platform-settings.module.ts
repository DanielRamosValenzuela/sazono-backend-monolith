import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { MailModule } from '../mail/mail.module';
import { SystemStatusService } from './application/system-status.service';
import { PlatformSettingsController } from './presentation/http/platform-settings.controller';

@Module({
  imports: [AuthModule, MailModule],
  controllers: [PlatformSettingsController],
  providers: [SystemStatusService, JwtAuthGuard, ProfileTypeGuard],
})
export class PlatformSettingsModule {}
