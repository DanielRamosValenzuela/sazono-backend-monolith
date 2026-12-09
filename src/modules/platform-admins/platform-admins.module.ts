import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { PlatformAdminsService } from './application/platform-admins.service';
import { PlatformAdminsController } from './presentation/http/platform-admins.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [PlatformAdminsController],
  providers: [PlatformAdminsService, JwtAuthGuard, ProfileTypeGuard],
})
export class PlatformAdminsModule {}
