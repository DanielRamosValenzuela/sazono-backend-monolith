import { Global, Module } from '@nestjs/common';
import { CacheModule } from '../cache/cache.module';
import { BranchAccessService } from './branch-access.service';
import { BranchTimezoneService } from './branch-timezone.service';

@Global()
@Module({
  imports: [CacheModule],
  providers: [BranchAccessService, BranchTimezoneService],
  exports: [BranchAccessService, BranchTimezoneService],
})
export class BranchAccessModule {}
