import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { PlatformAccessService } from '../../../../common/platform-access/platform-access.service';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { RequirePlatformOwner } from '../../../auth/decorators/require-platform-owner.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { BootstrapRestaurantService } from '../../application/bootstrap-restaurant.service';
import { SetRestaurantPlatformFeeService } from '../../application/set-restaurant-platform-fee.service';
import {
  RestaurantPlatformFeeResponseDto,
  SetRestaurantPlatformFeeDto,
} from './dto/restaurant-platform-fee.dto';
import { GetPlatformMetricsService } from '../../application/get-platform-metrics.service';
import { GetRestaurantBySlugService } from '../../application/get-restaurant-by-slug.service';
import { GetRestaurantDetailService } from '../../application/get-restaurant-detail.service';
import { ListRestaurantsService } from '../../application/list-restaurants.service';
import { SearchRestaurantsService } from '../../application/search-restaurants.service';
import { UpdateRestaurantService } from '../../application/update-restaurant.service';
import {
  BootstrapRestaurantDto,
  BootstrapRestaurantResponseDto,
} from './dto/bootstrap-restaurant.dto';
import {
  ListRestaurantsQueryDto,
  PaginatedRestaurantsResponseDto,
  RestaurantSummaryResponseDto,
} from './dto/list-restaurants.dto';
import { PlatformMetricsResponseDto } from './dto/platform-metrics.dto';
import { RestaurantBySlugResponseDto } from './dto/restaurant-by-slug.dto';
import { RestaurantDetailResponseDto } from './dto/restaurant-detail.dto';
import {
  RestaurantSearchResultDto,
  SearchRestaurantsQueryDto,
} from './dto/search-restaurants.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';

@ApiTags('restaurants')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('restaurants'))
export class RestaurantsController {
  constructor(
    private readonly bootstrapRestaurantService: BootstrapRestaurantService,
    private readonly listRestaurantsService: ListRestaurantsService,
    private readonly getPlatformMetricsService: GetPlatformMetricsService,
    private readonly getRestaurantDetailService: GetRestaurantDetailService,
    private readonly updateRestaurantService: UpdateRestaurantService,
    private readonly getRestaurantBySlugService: GetRestaurantBySlugService,
    private readonly searchRestaurantsService: SearchRestaurantsService,
    private readonly setRestaurantPlatformFeeService: SetRestaurantPlatformFeeService,
    private readonly platformAccess: PlatformAccessService,
  ) {}

  @Get('search')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Busca restaurantes activos por nombre, tolerando guiones, tildes y errores de tipeo; primero los que empiezan igual (para encontrar tu URL de login). Sin autenticacion.',
  })
  search(
    @Query() query: SearchRestaurantsQueryDto,
  ): Promise<RestaurantSearchResultDto[]> {
    return this.searchRestaurantsService.execute(query.q);
  }

  @Get('by-slug/:slug')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Resuelve el nombre publico de un restaurante por su slug de login. Sin autenticacion.',
  })
  getBySlug(@Param('slug') slug: string): Promise<RestaurantBySlugResponseDto> {
    return this.getRestaurantBySlugService.execute(slug);
  }

  @Get('platform-metrics')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Retorna metricas agregadas de la plataforma para el dashboard de administracion.',
  })
  async getPlatformMetrics(
    @CurrentAuthUser() authUser: JwtPayload,
  ): Promise<PlatformMetricsResponseDto> {
    return this.getPlatformMetricsService.execute(
      await this.platformAccess.isActiveOwner(authUser),
    );
  }

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Lista los restaurantes clientes con sus totales de sucursales y staff. Sin parametros devuelve un arreglo (maximo 200, mas recientes primero); con q, status, limit u offset devuelve { items, total, limit, offset }.',
  })
  listRestaurants(
    @Query() query: ListRestaurantsQueryDto,
  ): Promise<RestaurantSummaryResponseDto[] | PaginatedRestaurantsResponseDto> {
    return this.listRestaurantsService.execute(query);
  }

  @Get(':restaurantId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Retorna el detalle de un restaurante con sus sucursales y su staff.',
  })
  getRestaurantDetail(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
  ): Promise<RestaurantDetailResponseDto> {
    return this.getRestaurantDetailService.execute(
      restaurantId,
      authUser.profileId,
    );
  }

  @Patch(':restaurantId')
  @RequirePlatformOwner()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary: 'Actualiza parcialmente los datos de un restaurante cliente.',
  })
  updateRestaurant(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Body() dto: UpdateRestaurantDto,
  ): Promise<RestaurantSummaryResponseDto> {
    return this.updateRestaurantService.execute(
      restaurantId,
      dto,
      authUser.profileId,
    );
  }

  @Put(':restaurantId/platform-fee')
  @RequirePlatformOwner()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Programa la comision de plataforma de un restaurante desde el mes siguiente, con motivo. No cambia lo ya vendido.',
  })
  setPlatformFee(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Body() dto: SetRestaurantPlatformFeeDto,
  ): Promise<RestaurantPlatformFeeResponseDto> {
    return this.setRestaurantPlatformFeeService.execute(
      restaurantId,
      dto,
      authUser.profileId,
    );
  }

  @Post('bootstrap')
  @RequirePlatformOwner()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiOperation({
    summary:
      'Crea un restaurante cliente y la primera cuenta admin del restaurante.',
  })
  bootstrap(
    @Body() dto: BootstrapRestaurantDto,
  ): Promise<BootstrapRestaurantResponseDto> {
    return this.bootstrapRestaurantService.execute(dto);
  }
}
