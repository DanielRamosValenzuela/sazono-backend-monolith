import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BranchTipConfigService } from './application/branch-tip-config.service';
import { CreateBranchService } from './application/create-branch.service';
import { ListAuditLogsService } from './application/list-audit-logs.service';
import { ListBranchesService } from './application/list-branches.service';
import { UpdateBranchService } from './application/update-branch.service';
import { BranchesController } from './presentation/http/branches.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [BranchesController],
  providers: [
    CreateBranchService,
    ListBranchesService,
    ListAuditLogsService,
    UpdateBranchService,
    BranchTipConfigService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
  exports: [BranchTipConfigService],
})
export class BranchesModule {}
