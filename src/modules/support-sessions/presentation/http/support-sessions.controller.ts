import { Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { readRequestMeta } from '../../../../common/http/request-meta';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { AllowImpersonationWrite } from '../../../auth/decorators/impersonation.decorators';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { SupportSessionsService } from '../../application/support-sessions.service';
import { EndSupportSessionResponseDto } from './dto/support-sessions.dto';

@ApiTags('support-sessions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@Controller(buildVersionedControllerPath('support-sessions'))
export class SupportSessionsController {
  constructor(private readonly service: SupportSessionsService) {}

  @Post('current/end')
  @HttpCode(200)
  @AllowImpersonationWrite()
  @ApiOperation({
    summary:
      'Termina la sesión "Ver como" a la que pertenece el token. Es la única escritura permitida con un token de soporte; con un token normal responde 404 SUPPORT_SESSION_NOT_FOUND.',
  })
  endCurrent(
    @CurrentAuthUser() authUser: JwtPayload,
    @Req() request: Request,
  ): Promise<EndSupportSessionResponseDto> {
    return this.service.endCurrent(authUser, readRequestMeta(request));
  }
}
