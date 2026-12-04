import { Controller, Get } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { AppService } from './app.service';
import { buildVersionedControllerPath } from './common/http/api-version';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getStatus() {
    return this.appService.getStatus();
  }

  @SkipThrottle()
  @Get(buildVersionedControllerPath('health'))
  getLiveness() {
    return this.appService.getLiveness();
  }

  @SkipThrottle()
  @Get(buildVersionedControllerPath('health/ready'))
  getReadiness() {
    return this.appService.getReadiness();
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(buildVersionedControllerPath('app-config/staff-app'))
  getStaffAppConfig() {
    return this.appService.getStaffAppConfig();
  }
}
