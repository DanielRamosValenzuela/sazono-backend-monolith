import {
  Body,
  Controller,
  Get,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { readRequestMeta } from '../../../../common/http/request-meta';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequirePlatformOwner } from '../../../auth/decorators/require-platform-owner.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import {
  PlatformSettingsService,
  type SettingHistoryEntry,
  type SettingsListResponse,
  type UpdateSettingsResponse,
} from '../../application/platform-settings.service';
import {
  SystemStatusService,
  type SystemStatusResponse,
} from '../../application/system-status.service';
import {
  SettingsHistoryQueryDto,
  UpdatePlatformSettingsDto,
} from './dto/platform-settings.dto';

const DEFAULT_HISTORY_LIMIT = 20;

@ApiTags('platform-settings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
@Controller(buildVersionedControllerPath('platform'))
export class PlatformSettingsController {
  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly status: SystemStatusService,
  ) {}

  @Get('settings')
  @ApiOperation({
    summary:
      'Lista los ajustes de plataforma con su origen (base de datos, entorno o defecto).',
  })
  list(): Promise<SettingsListResponse> {
    return this.settings.listForAdmin();
  }

  @Patch('settings')
  @RequirePlatformOwner()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Cambia o restablece ajustes de plataforma con control de versión y auditoría.',
  })
  update(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
    @Body() dto: UpdatePlatformSettingsDto,
  ): Promise<UpdateSettingsResponse> {
    return this.settings.update(
      { profileId: authUser.profileId, authUserId: authUser.sub },
      dto,
      readRequestMeta(request),
    );
  }

  @Get('settings/history')
  @ApiOperation({
    summary: 'Historial auditado de cambios de ajustes de plataforma.',
  })
  history(
    @Query() query: SettingsHistoryQueryDto,
  ): Promise<{ items: SettingHistoryEntry[] }> {
    return this.settings.history(
      query.key,
      query.limit ?? DEFAULT_HISTORY_LIMIT,
    );
  }

  @Get('system-status')
  @ApiOperation({
    summary:
      'Estado de las integraciones y de la configuración de seguridad (solo indicadores, nunca valores secretos).',
  })
  systemStatus(): Promise<SystemStatusResponse> {
    return this.status.getStatus();
  }
}
