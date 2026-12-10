import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import { PlatformResetStaffPasswordService } from '../../application/platform-reset-staff-password.service';
import {
  PlatformStaffPasswordResetDto,
  PlatformStaffPasswordResetResponseDto,
} from './dto/platform-staff-password-reset.dto';

@ApiTags('restaurants')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('restaurants'))
export class RestaurantStaffCredentialsController {
  constructor(
    private readonly resetStaffPasswordService: PlatformResetStaffPasswordService,
  ) {}

  @Post(':restaurantId/staff/:staffUserId/password-reset')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequirePlatformOwner()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Acceso de emergencia: restablece la contraseña de un empleado activo del restaurante y devuelve una contraseña temporal una sola vez. Solo propietarios de la plataforma (SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED). Exige motivo de 10 a 500 caracteres y el correo de la cuenta escrito de nuevo; cierra todas sus sesiones, queda en la auditoría del restaurante y avisa al correo de la cuenta. Se rechaza si la identidad es compartida con otro restaurante o con una cuenta de plataforma.',
  })
  resetPassword(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Param('staffUserId', ParseUUIDPipe) staffUserId: string,
    @Body() dto: PlatformStaffPasswordResetDto,
  ): Promise<PlatformStaffPasswordResetResponseDto> {
    return this.resetStaffPasswordService.execute(
      authUser,
      restaurantId,
      staffUserId,
      dto,
      readRequestMeta(request),
    );
  }
}
