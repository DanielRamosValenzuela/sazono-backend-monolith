import {
  Controller,
  Get,
  Logger,
  Param,
  ParseUUIDPipe,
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
import { GetRestaurantAttentionService } from '../../application/get-restaurant-attention.service';
import { GetRestaurantFeeSummaryService } from '../../application/get-restaurant-fee-summary.service';
import { ListRestaurantActivityService } from '../../application/list-restaurant-activity.service';
import {
  ListRestaurantActivityQueryDto,
  RestaurantActivityResponseDto,
  RestaurantAttentionResponseDto,
  RestaurantFeeSummaryResponseDto,
} from './dto/restaurant-insights.dto';

@ApiTags('restaurants')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
@Controller(buildVersionedControllerPath('restaurants'))
export class RestaurantInsightsController {
  private readonly logger = new Logger(RestaurantInsightsController.name);

  constructor(
    private readonly getRestaurantAttentionService: GetRestaurantAttentionService,
    private readonly listRestaurantActivityService: ListRestaurantActivityService,
    private readonly getRestaurantFeeSummaryService: GetRestaurantFeeSummaryService,
  ) {}

  @Get(':restaurantId/attention')
  @ApiOperation({
    summary:
      'Estado operativo de un restaurante: por sucursal activa, lo que necesita atencion (boletas, impresoras, cobros de terminal, cuenta de pago, mesas, carta), mas el ultimo pedido y el ultimo pago. Solo lectura, sin identificadores ni errores.',
  })
  getAttention(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
  ): Promise<RestaurantAttentionResponseDto> {
    this.logRead(
      authUser,
      restaurantId,
      'GET /restaurants/:restaurantId/attention',
    );

    return this.getRestaurantAttentionService.execute(restaurantId);
  }

  @Get(':restaurantId/activity')
  @ApiOperation({
    summary:
      'Historial de cambios de datos del restaurante hechos desde la plataforma (RESTAURANT_UPDATED): fecha, nombre de pila de quien lo hizo y campos cambiados con valor anterior y nuevo. No incluye las sesiones "Ver como".',
  })
  listActivity(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query() query: ListRestaurantActivityQueryDto,
  ): Promise<RestaurantActivityResponseDto> {
    this.logRead(
      authUser,
      restaurantId,
      'GET /restaurants/:restaurantId/activity',
    );

    return this.listRestaurantActivityService.execute(restaurantId, query);
  }

  @Get(':restaurantId/fee-summary')
  @ApiOperation({
    summary:
      'Resumen de la comision de plataforma de los ultimos 6 periodos emitidos: ventas netas, arrastre, comision en puntos base, monto y estado. Sin notas ni desgloses.',
  })
  getFeeSummary(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
  ): Promise<RestaurantFeeSummaryResponseDto> {
    this.logRead(
      authUser,
      restaurantId,
      'GET /restaurants/:restaurantId/fee-summary',
    );

    return this.getRestaurantFeeSummaryService.execute(restaurantId);
  }

  private logRead(authUser: JwtPayload, restaurantId: string, route: string) {
    this.logger.log({
      event: 'platform.restaurant.read',
      platformAdminId: authUser.profileId,
      restaurantId,
      route,
    });
  }
}
