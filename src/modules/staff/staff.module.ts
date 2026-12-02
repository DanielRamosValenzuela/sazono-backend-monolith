import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateStaffUserService } from './application/create-staff-user.service';
import { ListStaffUsersService } from './application/list-staff-users.service';
import { ResetStaffPasswordService } from './application/reset-staff-password.service';
import { ResetStaffPinService } from './application/reset-staff-pin.service';
import { UpdateStaffUserService } from './application/update-staff-user.service';
import { StaffController } from './presentation/http/staff.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [StaffController],
  providers: [
    CreateStaffUserService,
    ListStaffUsersService,
    UpdateStaffUserService,
    ResetStaffPasswordService,
    ResetStaffPinService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class StaffModule {}
