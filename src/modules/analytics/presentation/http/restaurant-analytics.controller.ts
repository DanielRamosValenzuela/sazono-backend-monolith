import {
  Controller,
  Get,
  Header,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { GetRestaurantStatusService } from '../../application/get-restaurant-status.service';
import { GetRestaurantSummaryService } from '../../application/get-restaurant-summary.service';
import {
  parseBranchIds,
  type RestaurantStatusResponse,
  type RestaurantSummaryResponse,
} from '../../application/restaurant-analytics';
import {
  RestaurantStatusQueryDto,
  RestaurantSummaryQueryDto,
} from './dto/restaurant-analytics.dto';
import { NoImpersonation } from '../../../auth/decorators/impersonation.decorators';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('analytics'))
export class RestaurantAnalyticsController {
  constructor(
    private readonly getRestaurantSummaryService: GetRestaurantSummaryService,
    private readonly getRestaurantStatusService: GetRestaurantStatusService,
  ) {}

  @Get('restaurant/summary')
  @NoImpersonation('csv')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Vista consolidada de ventas de las sucursales activas donde el usuario es administrador: indicadores del período por sucursal y en total, comparación opcional con el período anterior, medios de pago y serie diaria. Cada sucursal usa su propio día de negocio. Máximo 92 días y 20 sucursales. Con format=csv descarga una fila por sucursal más el total. Solo lectura. Rol: ADMIN.',
  })
  async getSummary(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: RestaurantSummaryQueryDto,
  ): Promise<RestaurantSummaryResponse | StreamableFile> {
    const { format, branchIds, ...rest } = query;
    const parsed = { ...rest, branchIds: parseBranchIds(branchIds) };

    if (format === 'csv') {
      const download = await this.getRestaurantSummaryService.executeCsv(
        authUser,
        parsed,
      );

      return new StreamableFile(download.stream, {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="${download.filename}"`,
      });
    }

    return this.getRestaurantSummaryService.execute(authUser, parsed);
  }

  @Get('restaurant/status')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Estado actual de las sucursales activas donde el usuario es administrador: cuentas abiertas, mesas ocupadas y alertas por sucursal, más las cuentas de pago con problemas a nivel restaurante. Solo lectura. Rol: ADMIN.',
  })
  getStatus(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: RestaurantStatusQueryDto,
  ): Promise<RestaurantStatusResponse> {
    return this.getRestaurantStatusService.execute(authUser, {
      branchIds: parseBranchIds(query.branchIds),
    });
  }
}
