import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { SupportSessionsService } from './application/support-sessions.service';
import { PlatformSupportSessionsController } from './presentation/http/platform-support-sessions.controller';
import { SupportSessionsController } from './presentation/http/support-sessions.controller';

@Module({
  imports: [AuditModule, AuthModule, JwtModule.register({})],
  controllers: [PlatformSupportSessionsController, SupportSessionsController],
  providers: [SupportSessionsService, JwtAuthGuard, ProfileTypeGuard],
})
export class SupportSessionsModule {}
