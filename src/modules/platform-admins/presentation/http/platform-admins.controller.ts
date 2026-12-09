import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
  PlatformAdminsService,
  type PlatformAdminActor,
} from '../../application/platform-admins.service';
import {
  CreatePlatformAdminDto,
  PlatformAdminResponseDto,
  PlatformAdminsListResponseDto,
  UpdatePlatformAdminDto,
} from './dto/platform-admins.dto';

const actorOf = (authUser: JwtPayload): PlatformAdminActor => ({
  profileId: authUser.profileId,
  authUserId: authUser.sub,
});

@ApiTags('platform-admins')
@ApiBearerAuth()
@RequirePlatformOwner()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
@Controller(buildVersionedControllerPath('platform/admins'))
export class PlatformAdminsController {
  constructor(private readonly service: PlatformAdminsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Equipo de plataforma: administradores con su correo, rol y estado. Solo propietarios.',
  })
  list(
    @CurrentAuthUser() authUser: JwtPayload,
  ): Promise<PlatformAdminsListResponseDto> {
    return this.service.list(actorOf(authUser));
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Crea una cuenta SUPPORT activa con su contraseña inicial (nunca se devuelve).',
  })
  create(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
    @Body() dto: CreatePlatformAdminDto,
  ): Promise<PlatformAdminResponseDto> {
    return this.service.create(
      actorOf(authUser),
      dto,
      readRequestMeta(request),
    );
  }

  @Patch(':adminId')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Activa, desactiva o cambia el rol de un administrador. Cerrar el acceso revoca sus sesiones. No se puede cambiar a uno mismo ni dejar la plataforma sin propietario activo.',
  })
  update(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('adminId', ParseUUIDPipe) adminId: string,
    @Req() request: Request,
    @Body() dto: UpdatePlatformAdminDto,
  ): Promise<PlatformAdminResponseDto> {
    return this.service.update(
      actorOf(authUser),
      adminId,
      dto,
      readRequestMeta(request),
    );
  }
}
