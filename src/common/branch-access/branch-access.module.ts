import { Global, Module } from '@nestjs/common';
import { CacheModule } from '../cache/cache.module';
import { BranchAccessService } from './branch-access.service';
import { BranchFloorSettingsService } from './branch-floor-settings.service';
import { BranchTimezoneService } from './branch-timezone.service';

@Global()
@Module({
  imports: [CacheModule],
  providers: [
    BranchAccessService,
    BranchTimezoneService,
    BranchFloorSettingsService,
  ],
  exports: [
    BranchAccessService,
    BranchTimezoneService,
    BranchFloorSettingsService,
  ],
})
export class BranchAccessModule {}
