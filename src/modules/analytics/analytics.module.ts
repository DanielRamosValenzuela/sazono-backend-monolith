import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { GetBranchAttentionService } from './application/get-branch-attention.service';
import { GetBranchSummaryService } from './application/get-branch-summary.service';
import { BranchAnalyticsPrismaRepository } from './infrastructure/prisma/branch-analytics.prisma.repository';
import { BranchAttentionPrismaRepository } from './infrastructure/prisma/branch-attention.prisma.repository';
import { ReportsInsightsPrismaRepository } from '../reports/infrastructure/reports-insights.prisma.repository';
import { ReportsPrismaRepository } from '../reports/infrastructure/reports.prisma.repository';
import { AnalyticsController } from './presentation/http/analytics.controller';

@Module({
  imports: [AuthModule],
  controllers: [AnalyticsController],
  providers: [
    GetBranchSummaryService,
    GetBranchAttentionService,
    BranchAnalyticsPrismaRepository,
    BranchAttentionPrismaRepository,
    ReportsInsightsPrismaRepository,
    ReportsPrismaRepository,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class AnalyticsModule {}
