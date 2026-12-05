import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { AbandonTableSessionService } from '../../application/abandon-table-session.service';
import { AssignTableSessionService } from '../../application/assign-table-session.service';
import { CreateTableService } from '../../application/create-table.service';
import { CreateTableZoneService } from '../../application/create-table-zone.service';
import { CloseTableSessionService } from '../../application/close-table-session.service';
import { DeleteTableService } from '../../application/delete-table.service';
import { DeleteTableZoneService } from '../../application/delete-table-zone.service';
import { GetCurrentTableSessionService } from '../../application/get-current-table-session.service';
import { ListBranchStaffService } from '../../application/list-branch-staff.service';
import { ListTablesService } from '../../application/list-tables.service';
import { MergeTableSessionsService } from '../../application/merge-table-sessions.service';
import { MoveTableSessionService } from '../../application/move-table-session.service';
import { ListTableZonesService } from '../../application/list-table-zones.service';
import { ListCounterSessionsService } from '../../application/list-counter-sessions.service';
import { GetCounterBoardService } from '../../application/get-counter-board.service';
import { OpenCounterSessionService } from '../../application/open-counter-session.service';
import { RenameCounterSessionService } from '../../application/rename-counter-session.service';
import { OpenTableSessionService } from '../../application/open-table-session.service';
import { RenameTableZoneService } from '../../application/rename-table-zone.service';
import { RotateTableQrService } from '../../application/rotate-table-qr.service';
import { SetTableZoneService } from '../../application/set-table-zone.service';
import { SetZoneStaffService } from '../../application/set-zone-staff.service';
import { TableAssistanceService } from '../../application/table-assistance.service';
import { UpdateTableService } from '../../application/update-table.service';
import {
  AbandonTableSessionDto,
  AcknowledgeAssistanceDto,
  AssignTableSessionDto,
  BranchStaffMemberResponseDto,
  CloseTableSessionDto,
  CounterBoardResponseDto,
  CounterSessionListItemDto,
  CounterSessionResponseDto,
  CreateTableDto,
  CreateTableZoneDto,
  ListCounterBoardQueryDto,
  ListCounterSessionsQueryDto,
  ListTablesQueryDto,
  MergeTableSessionsDto,
  MergeTableSessionsResponseDto,
  MoveTableSessionDto,
  MoveTableSessionResponseDto,
  OpenCounterSessionDto,
  OpenTableSessionDto,
  RenameCounterSessionDto,
  RenameTableZoneDto,
  SetTableZoneDto,
  SetZoneStaffDto,
  TableAssistanceRequestDto,
  TableResponseDto,
  TableSessionResponseDto,
  TableZoneResponseDto,
} from './dto/floor.dto';
import { UpdateTableDto } from './dto/table-management.dto';

@ApiTags('floor')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('floor'))
export class FloorController {
  constructor(
    private readonly createTableService: CreateTableService,
    private readonly listTablesService: ListTablesService,
    private readonly openTableSessionService: OpenTableSessionService,
    private readonly getCurrentTableSessionService: GetCurrentTableSessionService,
    private readonly closeTableSessionService: CloseTableSessionService,
    private readonly abandonTableSessionService: AbandonTableSessionService,
    private readonly assignTableSessionService: AssignTableSessionService,
    private readonly createTableZoneService: CreateTableZoneService,
    private readonly listTableZonesService: ListTableZonesService,
    private readonly renameTableZoneService: RenameTableZoneService,
    private readonly deleteTableZoneService: DeleteTableZoneService,
    private readonly setTableZoneService: SetTableZoneService,
    private readonly setZoneStaffService: SetZoneStaffService,
    private readonly listBranchStaffService: ListBranchStaffService,
    private readonly openCounterSessionService: OpenCounterSessionService,
    private readonly listCounterSessionsService: ListCounterSessionsService,
    private readonly renameCounterSessionService: RenameCounterSessionService,
    private readonly tableAssistanceService: TableAssistanceService,
    private readonly updateTableService: UpdateTableService,
    private readonly rotateTableQrService: RotateTableQrService,
    private readonly deleteTableService: DeleteTableService,
    private readonly getCounterBoardService: GetCounterBoardService,
    private readonly moveTableSessionService: MoveTableSessionService,
    private readonly mergeTableSessionsService: MergeTableSessionsService,
  ) {}

  @Post('tables')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Crea una mesa operativa dentro de una sucursal.',
  })
  createTable(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateTableDto,
  ): Promise<TableResponseDto> {
    return this.createTableService.execute(authUser, dto);
  }

  @Get('tables')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista las mesas de una sucursal junto a la sesion activa, si existe.',
  })
  async listTables(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListTablesQueryDto,
  ): Promise<TableResponseDto[]> {
    return this.tableAssistanceService.withRequests(
      await this.listTablesService.execute(authUser, query),
    );
  }

  @Post('tables/:tableId/assistance/acknowledge')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Marca como atendido el aviso del comensal (llamar al mesero o pedir la cuenta). Sin type limpia ambos. Devuelve los avisos que siguen pendientes.',
  })
  acknowledgeAssistance(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() dto: AcknowledgeAssistanceDto,
  ): Promise<TableAssistanceRequestDto[]> {
    return this.tableAssistanceService.acknowledge(authUser, tableId, dto.type);
  }

  @Post('table-sessions/open')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Abre una nueva TableSession manual para una mesa.',
  })
  openTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: OpenTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    return this.openTableSessionService.execute(authUser, dto);
  }

  @Get('tables/:tableId/current-session')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Retorna la sesion activa actual de una mesa para retomar operacion.',
  })
  getCurrentTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
  ): Promise<TableSessionResponseDto> {
    return this.getCurrentTableSessionService.execute(authUser, tableId);
  }

  @Post('table-sessions/:tableSessionId/close')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Cierra manualmente una mesa cuando la cuenta activa ya no tiene saldo pendiente. En mesa virtual exige ademas todas las ordenes entregadas (409 si no).',
  })
  closeTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: CloseTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    return this.closeTableSessionService.execute(authUser, tableSessionId, dto);
  }

  @Post('table-sessions/:tableSessionId/abandon')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Marca una sesion como abandonada por deuda o retiro sin pago. Solo caja, supervisor o admin; en sesiones de mesa virtual tambien un mesero.',
  })
  abandonTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: AbandonTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    return this.abandonTableSessionService.execute(
      authUser,
      tableSessionId,
      dto,
    );
  }

  @Post('table-sessions/:tableSessionId/move')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Mueve la cuenta de una mesa a otra mesa libre de la misma sucursal sin perder pedidos ni comandas. Admin, supervisor, caja o mesero. Idempotente: si la sesión ya está en la mesa destino responde moved=false.',
  })
  moveTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: MoveTableSessionDto,
  ): Promise<MoveTableSessionResponseDto> {
    return this.moveTableSessionService.execute(authUser, tableSessionId, dto);
  }

  @Post('table-sessions/:tableSessionId/merge')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Une la cuenta de esta mesa (origen, sin pagos ni descuentos) a la cuenta de otra mesa abierta. Solo caja, supervisor o admin. No es reversible. Idempotente: un reintento responde merged=false.',
  })
  mergeTableSessions(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: MergeTableSessionsDto,
  ): Promise<MergeTableSessionsResponseDto> {
    return this.mergeTableSessionsService.execute(
      authUser,
      tableSessionId,
      dto,
    );
  }

  @Post('table-sessions/:tableSessionId/assign')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Asigna o reasigna la mesa a un miembro del staff. Requiere la asignacion formal activada en la sucursal. Mesero/cajero solo pueden autoasignarse una mesa libre o cuyo mesero ya no esta activo (403 TABLE_ASSIGNED_TO_OTHER_STAFF si otro mesero la atiende); admin/supervisor puede asignar y reasignar a cualquiera.',
  })
  assignTableSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: AssignTableSessionDto,
  ): Promise<TableSessionResponseDto> {
    return this.assignTableSessionService.execute(
      authUser,
      tableSessionId,
      dto,
    );
  }

  @Get('zones')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Lista las zonas de mesas de una sucursal.',
  })
  listTableZones(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListTablesQueryDto,
  ): Promise<TableZoneResponseDto[]> {
    return this.listTableZonesService.execute(authUser, query);
  }

  @Post('zones')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Crea una zona de mesas dentro de una sucursal.',
  })
  createTableZone(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateTableZoneDto,
  ): Promise<TableZoneResponseDto> {
    return this.createTableZoneService.execute(authUser, dto);
  }

  @Patch('zones/:zoneId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Renombra una zona de mesas existente.',
  })
  renameTableZone(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: RenameTableZoneDto,
  ): Promise<TableZoneResponseDto> {
    return this.renameTableZoneService.execute(authUser, zoneId, dto);
  }

  @Delete('zones/:zoneId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Elimina una zona de mesas.',
  })
  deleteTableZone(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
  ): Promise<void> {
    return this.deleteTableZoneService.execute(authUser, zoneId);
  }

  @Patch('tables/:tableId/zone')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Asigna o quita la zona de una mesa.',
  })
  setTableZone(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() dto: SetTableZoneDto,
  ): Promise<TableResponseDto> {
    return this.setTableZoneService.execute(authUser, tableId, dto);
  }

  @Patch('tables/:tableId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita código, nombre y capacidad de una mesa, o la deshabilita y rehabilita (ADMIN o SUPERVISOR). Cambiar el código o deshabilitar exige que no tenga una cuenta abierta (409 TABLE_HAS_ACTIVE_SESSION).',
  })
  updateTable(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() dto: UpdateTableDto,
  ): Promise<TableResponseDto> {
    return this.updateTableService.execute(authUser, tableId, dto);
  }

  @Post('tables/:tableId/rotate-qr')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Genera un nuevo QR para la mesa (solo ADMIN). El QR impreso anterior deja de funcionar.',
  })
  rotateTableQr(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
  ): Promise<TableResponseDto> {
    return this.rotateTableQrService.execute(authUser, tableId);
  }

  @Delete('tables/:tableId')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina una mesa que nunca tuvo cuentas (solo ADMIN). Si ya tiene historial responde 409 TABLE_HAS_HISTORY: deshabilítala.',
  })
  deleteTable(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableId', ParseUUIDPipe) tableId: string,
  ): Promise<void> {
    return this.deleteTableService.execute(authUser, tableId);
  }

  @Put('zones/:zoneId/staff')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Reemplaza el equipo asignado a una zona de mesas.',
  })
  setZoneStaff(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: SetZoneStaffDto,
  ): Promise<TableZoneResponseDto> {
    return this.setZoneStaffService.execute(authUser, zoneId, dto);
  }

  @Post('counter-sessions')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Abre un ticket de mesa virtual (sesion + cuenta sobre la mesa virtual de la sucursal). Admin, supervisor, mesero o cajero.',
  })
  openCounterSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: OpenCounterSessionDto,
  ): Promise<CounterSessionResponseDto> {
    return this.openCounterSessionService.execute(authUser, dto);
  }

  @Get('counter-sessions')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista los tickets de mesa virtual activos con cuenta, ordenes y estado de entrega. mine=true filtra los abiertos por el solicitante.',
  })
  listCounterSessions(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListCounterSessionsQueryDto,
  ): Promise<CounterSessionListItemDto[]> {
    return this.listCounterSessionsService.execute(authUser, query);
  }

  @Get('counter-board')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Tablero de mesa virtual en una sola consulta: secciones ready, active y done con conteos, busqueda por numero o nombre y limites por seccion.',
  })
  getCounterBoard(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListCounterBoardQueryDto,
  ): Promise<CounterBoardResponseDto> {
    return this.getCounterBoardService.execute(authUser, query);
  }

  @Patch('counter-sessions/:tableSessionId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Cambia el nombre del cliente de un ticket de mesa virtual activo.',
  })
  renameCounterSession(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('tableSessionId', ParseUUIDPipe) tableSessionId: string,
    @Body() dto: RenameCounterSessionDto,
  ): Promise<CounterSessionResponseDto> {
    return this.renameCounterSessionService.execute(
      authUser,
      tableSessionId,
      dto,
    );
  }

  @Get('branch-staff')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista el equipo con rol operativo activo en una sucursal, para gestionar zonas.',
  })
  listBranchStaff(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListTablesQueryDto,
  ): Promise<BranchStaffMemberResponseDto[]> {
    return this.listBranchStaffService.execute(authUser, query);
  }
}
