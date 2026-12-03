import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { CreateBranchService } from '../../application/create-branch.service';
import { ListAuditLogsService } from '../../application/list-audit-logs.service';
import { ListBranchesService } from '../../application/list-branches.service';
import { UpdateBranchService } from '../../application/update-branch.service';
import {
  CreateBranchDto,
  CreateBranchResponseDto,
} from './dto/create-branch.dto';
import { BranchResponseDto, UpdateBranchDto } from './dto/branch.dto';
import {
  ListAuditLogsQueryDto,
  ListAuditLogsResponseDto,
} from './dto/audit-logs.dto';

@ApiTags('branches')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('branches'))
export class BranchesController {
  constructor(
    private readonly createBranchService: CreateBranchService,
    private readonly listBranchesService: ListBranchesService,
    private readonly updateBranchService: UpdateBranchService,
    private readonly listAuditLogsService: ListAuditLogsService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista las sucursales del restaurante autenticado. Quien es ADMIN de todas las sucursales las ve todas; el resto, solo aquellas donde tiene un rol.',
  })
  findAll(
    @CurrentAuthUser() authUser: JwtPayload,
  ): Promise<BranchResponseDto[]> {
    return this.listBranchesService.execute(authUser);
  }

  @Post()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea una sucursal para el restaurante autenticado y asigna ADMIN al creador. Requiere ser ADMIN de todas las sucursales existentes (o el primer alta del restaurante).',
  })
  create(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateBranchDto,
  ): Promise<CreateBranchResponseDto> {
    return this.createBranchService.execute(authUser, dto);
  }

  @Patch(':branchId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Actualiza parcialmente una sucursal y sus settings. Requiere rol ADMIN en la sucursal.',
  })
  update(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: UpdateBranchDto,
  ): Promise<BranchResponseDto> {
    return this.updateBranchService.execute(authUser, branchId, dto);
  }

  @Get(':branchId/audit-logs')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista el registro de actividad de la sucursal (mas reciente primero, paginado por cursor). Solo ADMIN.',
  })
  listAuditLogs(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: ListAuditLogsQueryDto,
  ): Promise<ListAuditLogsResponseDto> {
    return this.listAuditLogsService.execute(authUser, branchId, query);
  }
}
