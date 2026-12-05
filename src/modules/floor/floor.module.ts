import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AbandonTableSessionService } from './application/abandon-table-session.service';
import { AssignTableSessionService } from './application/assign-table-session.service';
import { CreateTableService } from './application/create-table.service';
import { CreateTableZoneService } from './application/create-table-zone.service';
import { CloseTableSessionService } from './application/close-table-session.service';
import { DeleteTableService } from './application/delete-table.service';
import { DeleteTableZoneService } from './application/delete-table-zone.service';
import { GetCurrentTableSessionService } from './application/get-current-table-session.service';
import { ListBranchStaffService } from './application/list-branch-staff.service';
import { ListTablesService } from './application/list-tables.service';
import { ListTableZonesService } from './application/list-table-zones.service';
import { EnsureCounterTableService } from './application/ensure-counter-table.service';
import { ListCounterSessionsService } from './application/list-counter-sessions.service';
import { GetCounterBoardService } from './application/get-counter-board.service';
import { OpenCounterSessionService } from './application/open-counter-session.service';
import { RenameCounterSessionService } from './application/rename-counter-session.service';
import { OpenTableSessionService } from './application/open-table-session.service';
import { RenameTableZoneService } from './application/rename-table-zone.service';
import { SetTableZoneService } from './application/set-table-zone.service';
import { SetZoneStaffService } from './application/set-zone-staff.service';
import { TableAssistanceService } from './application/table-assistance.service';
import { RotateTableQrService } from './application/rotate-table-qr.service';
import { UpdateTableService } from './application/update-table.service';
import { AbandonStaleCounterSessionsService } from './application/abandon-stale-counter-sessions.service';
import { AbandonStaleCounterSessionsScheduler } from './infrastructure/abandon-stale-counter-sessions.scheduler';
import { QrAssistanceController } from './presentation/http/qr-assistance.controller';
import { FloorController } from './presentation/http/floor.controller';
import { MergeTableSessionsService } from './application/merge-table-sessions.service';
import { MoveTableSessionService } from './application/move-table-session.service';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [FloorController, QrAssistanceController],
  providers: [
    CreateTableService,
    ListTablesService,
    TableAssistanceService,
    OpenTableSessionService,
    GetCurrentTableSessionService,
    CloseTableSessionService,
    AbandonTableSessionService,
    AssignTableSessionService,
    CreateTableZoneService,
    ListTableZonesService,
    RenameTableZoneService,
    DeleteTableZoneService,
    SetTableZoneService,
    SetZoneStaffService,
    UpdateTableService,
    RotateTableQrService,
    DeleteTableService,
    ListBranchStaffService,
    EnsureCounterTableService,
    OpenCounterSessionService,
    ListCounterSessionsService,
    GetCounterBoardService,
    RenameCounterSessionService,
    AbandonStaleCounterSessionsService,
    AbandonStaleCounterSessionsScheduler,
    MoveTableSessionService,
    MergeTableSessionsService,
    JwtAuthGuard,
    ProfileTypeGuard,
  ],
})
export class FloorModule {}
