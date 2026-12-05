import { Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { WaitBranchPulseService } from '../../application/wait-branch-pulse.service';
import {
  BranchPulseQueryDto,
  BranchPulseResponseDto,
} from './dto/branch-pulse.dto';

@ApiTags('notifications')
@Controller(buildVersionedControllerPath('notifications'))
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@ApiBearerAuth()
export class BranchPulseController {
  constructor(private readonly waitBranchPulse: WaitBranchPulseService) {}

  @Get('pulse')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Long-poll de cambios de la sucursal: responde con los temas (kitchen, floor, alerts) que cambiaron después del cursor o vacío al vencer la espera.',
  })
  async pulse(
    @CurrentAuthUser() user: JwtPayload,
    @Query() query: BranchPulseQueryDto,
    @Req() request: Request,
  ): Promise<BranchPulseResponseDto> {
    const abort = new AbortController();

    request.on('close', () => abort.abort());

    return this.waitBranchPulse.execute(user, query, abort.signal);
  }
}
