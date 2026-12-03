import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { GetBranchAttentionService } from '../../application/get-branch-attention.service';
import { GetBranchSummaryService } from '../../application/get-branch-summary.service';
import {
  BranchAttentionResponseDto,
  BranchSummaryResponseDto,
  GetBranchSummaryQueryDto,
} from './dto/analytics.dto';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('analytics'))
export class AnalyticsController {
  constructor(
    private readonly getBranchSummaryService: GetBranchSummaryService,
    private readonly getBranchAttentionService: GetBranchAttentionService,
  ) {}

  @Get('branches/:branchId/summary')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Retorna el resumen operativo de una sucursal para el dashboard staff. Acepta from/to opcionales (YYYY-MM-DD) para acotar la serie diaria, pedidos por estado y top productos a un rango elegido; sin ellos usa los ultimos 7 dias para las tres.',
  })
  getBranchSummary(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: GetBranchSummaryQueryDto,
  ): Promise<BranchSummaryResponseDto> {
    return this.getBranchSummaryService.execute(authUser, branchId, query);
  }

  @Get('branches/:branchId/attention')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista lo que requiere atencion en la sucursal: documentos tributarios rechazados o detenidos, impresoras sin conexion, cobros de terminal en estado desconocido, cuentas de pago con error, mesas abiertas hace demasiado y productos agotados de la carta publicada. Solo incluye los tipos con casos pendientes. Roles: admin y supervisor. Cache de 15 segundos por sucursal.',
  })
  getBranchAttention(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ): Promise<BranchAttentionResponseDto> {
    return this.getBranchAttentionService.execute(authUser, branchId);
  }
}
