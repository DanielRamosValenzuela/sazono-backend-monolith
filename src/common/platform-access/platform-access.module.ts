import { Global, Module } from '@nestjs/common';
import { CacheModule } from '../cache/cache.module';
import { PlatformAccessService } from './platform-access.service';

@Global()
@Module({
  imports: [CacheModule],
  providers: [PlatformAccessService],
  exports: [PlatformAccessService],
})
export class PlatformAccessModule {}
