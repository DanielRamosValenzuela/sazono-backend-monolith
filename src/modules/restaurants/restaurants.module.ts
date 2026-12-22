import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { MailModule } from '../mail/mail.module';
import { BootstrapRestaurantService } from './application/bootstrap-restaurant.service';
import { GetPlatformMetricsService } from './application/get-platform-metrics.service';
import { GetRestaurantBySlugService } from './application/get-restaurant-by-slug.service';
import { GetRestaurantAttentionService } from './application/get-restaurant-attention.service';
import { GetRestaurantDetailService } from './application/get-restaurant-detail.service';
import { GetRestaurantFeeSummaryService } from './application/get-restaurant-fee-summary.service';
import { ListRestaurantActivityService } from './application/list-restaurant-activity.service';
import { ListRestaurantsService } from './application/list-restaurants.service';
import { PlatformResetStaffPasswordService } from './application/platform-reset-staff-password.service';
import { SearchRestaurantsService } from './application/search-restaurants.service';
import { SetRestaurantPlatformFeeService } from './application/set-restaurant-platform-fee.service';
import { UpdateRestaurantService } from './application/update-restaurant.service';
import { RestaurantInsightsController } from './presentation/http/restaurant-insights.controller';
import { RestaurantStaffCredentialsController } from './presentation/http/restaurant-staff-credentials.controller';
import { RestaurantsController } from './presentation/http/restaurants.controller';

@Module({
  imports: [AuthModule, AuditModule, AnalyticsModule, MailModule],
  controllers: [
    RestaurantsController,
    RestaurantInsightsController,
    RestaurantStaffCredentialsController,
  ],
  providers: [
    PlatformResetStaffPasswordService,
    BootstrapRestaurantService,
    ListRestaurantsService,
    GetPlatformMetricsService,
    GetRestaurantDetailService,
    GetRestaurantAttentionService,
    ListRestaurantActivityService,
    GetRestaurantFeeSummaryService,
    GetRestaurantBySlugService,
    SearchRestaurantsService,
    SetRestaurantPlatformFeeService,
    UpdateRestaurantService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class RestaurantsModule {}
