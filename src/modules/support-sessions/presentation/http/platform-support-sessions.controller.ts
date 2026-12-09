import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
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
import { SupportSessionsService } from '../../application/support-sessions.service';
import {
  EndSupportSessionResponseDto,
  ListSupportSessionsQueryDto,
  ListSupportSessionsResponseDto,
  StartSupportSessionDto,
  StartSupportSessionResponseDto,
} from './dto/support-sessions.dto';

@ApiTags('support-sessions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
@Controller(buildVersionedControllerPath('platform/support-sessions'))
export class PlatformSupportSessionsController {
  constructor(private readonly service: SupportSessionsService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Abre una sesión "Ver como" de solo lectura sobre un restaurante (cualquier estado). Devuelve un token de 30 minutos sin refresh. Exige un motivo de 10 a 500 caracteres, queda en la auditoría del restaurante y se permiten hasta 3 sesiones abiertas por administrador.',
  })
  start(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
    @Body() dto: StartSupportSessionDto,
  ): Promise<StartSupportSessionResponseDto> {
    return this.service.start(authUser, dto, readRequestMeta(request));
  }

  @Post(':sessionId/end')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Termina una sesión "Ver como" (quien la abrió o cualquier propietario). Es idempotente: terminar una sesión ya terminada devuelve la misma fecha de término.',
  })
  end(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ): Promise<EndSupportSessionResponseDto> {
    return this.service.end(authUser, sessionId, readRequestMeta(request));
  }

  @Get('mine')
  @ApiOperation({
    summary:
      'Tus propias sesiones "Ver como", las más recientes primero, con el estado calculado (ACTIVE, ENDED o EXPIRED). El filtro por operador sale del token, nunca de la consulta. Sirve para encontrar y terminar las que dejaste abiertas.',
  })
  listMine(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListSupportSessionsQueryDto,
  ): Promise<ListSupportSessionsResponseDto> {
    return this.service.listMine(authUser, query);
  }

  @Get()
  @RequirePlatformOwner()
  @ApiOperation({
    summary:
      'Historial de sesiones "Ver como", las más recientes primero, con el estado calculado (ACTIVE, ENDED o EXPIRED). Solo propietarios.',
  })
  list(
    @Query() query: ListSupportSessionsQueryDto,
  ): Promise<ListSupportSessionsResponseDto> {
    return this.service.list(query);
  }
}
