import { Global, Module } from '@nestjs/common';
import { CacheModule } from '../cache/cache.module';
import { BranchAccessService } from './branch-access.service';
import { BranchFloorSettingsService } from './branch-floor-settings.service';
import { BranchTimezoneService } from './branch-timezone.service';
import { SupportSessionViewService } from './support-session-view.service';

@Global()
@Module({
  imports: [CacheModule],
  providers: [
    BranchAccessService,
    BranchTimezoneService,
    BranchFloorSettingsService,
    SupportSessionViewService,
  ],
  exports: [
    BranchAccessService,
    BranchTimezoneService,
    BranchFloorSettingsService,
    SupportSessionViewService,
  ],
})
export class BranchAccessModule {}
