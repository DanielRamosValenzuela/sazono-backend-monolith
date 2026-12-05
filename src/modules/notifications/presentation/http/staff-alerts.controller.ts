import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CreateStaffAlertService } from '../../application/create-staff-alert.service';
import { ListStaffAlertsService } from '../../application/list-staff-alerts.service';
import {
  CreateStaffAlertDto,
  ListStaffAlertsQueryDto,
  StaffAlertResponseDto,
} from './dto/staff-alert.dto';

@ApiTags('notifications')
@Controller(buildVersionedControllerPath('notifications/alerts'))
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@ApiBearerAuth()
export class StaffAlertsController {
  constructor(
    private readonly createStaffAlert: CreateStaffAlertService,
    private readonly listStaffAlerts: ListStaffAlertsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Envía un aviso corto a uno o más roles de la sucursal (por ejemplo cocina a meseros).',
  })
  @ApiResponse({ status: 201, type: StaffAlertResponseDto })
  create(
    @CurrentAuthUser() user: JwtPayload,
    @Body() dto: CreateStaffAlertDto,
  ): Promise<StaffAlertResponseDto> {
    return this.createStaffAlert.execute(user, dto);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Avisos de las últimas 24 horas dirigidos a algún rol de la persona en la sucursal o enviados por ella (máximo 50).',
  })
  @ApiResponse({ status: 200, type: StaffAlertResponseDto, isArray: true })
  list(
    @CurrentAuthUser() user: JwtPayload,
    @Query() query: ListStaffAlertsQueryDto,
  ): Promise<StaffAlertResponseDto[]> {
    return this.listStaffAlerts.execute(user, query);
  }
}
