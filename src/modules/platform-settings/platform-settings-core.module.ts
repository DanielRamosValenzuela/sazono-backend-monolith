import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { PlatformSettingsService } from './application/platform-settings.service';

@Global()
@Module({
  imports: [AuditModule],
  providers: [PlatformSettingsService],
  exports: [PlatformSettingsService],
})
export class PlatformSettingsCoreModule {}
