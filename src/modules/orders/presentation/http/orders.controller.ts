import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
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
import { CancelOrderService } from '../../application/cancel-order.service';
import { CreateWaiterOrderService } from '../../application/create-waiter-order.service';
import { DeliverOrderService } from '../../application/deliver-order.service';
import { parseOrderIdempotencyKey } from '../../application/order-idempotency';
import { GetOrderDetailService } from '../../application/get-order-detail.service';
import { ListBranchReadySummaryService } from '../../application/list-branch-ready-summary.service';
import { ListSessionOrdersService } from '../../application/list-session-orders.service';
import {
  BranchReadySummaryItemDto,
  CancelOrderDto,
  CreateWaiterOrderDto,
  DeliverOrderDto,
  ListBranchReadySummaryQueryDto,
  ListOrdersQueryDto,
  OrderResponseDto,
} from './dto/orders.dto';

@ApiTags('orders')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('orders'))
export class OrdersController {
  constructor(
    private readonly createWaiterOrderService: CreateWaiterOrderService,
    private readonly listSessionOrdersService: ListSessionOrdersService,
    private readonly getOrderDetailService: GetOrderDetailService,
    private readonly deliverOrderService: DeliverOrderService,
    private readonly cancelOrderService: CancelOrderService,
    private readonly listBranchReadySummaryService: ListBranchReadySummaryService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea una orden pospago de mesero, la carga a la cuenta y la enruta a las estaciones. Roles: admin, supervisor, mesero, cajero y cocina. El header Idempotency-Key es opcional: con la misma clave y el mismo pedido un reintento devuelve la orden ya creada; con la misma clave y otro pedido responde 409 IDEMPOTENCY_KEY_REUSED.',
  })
  createWaiterOrder(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateWaiterOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<OrderResponseDto> {
    return this.createWaiterOrderService.execute(
      authUser,
      dto,
      parseOrderIdempotencyKey(idempotencyKey),
    );
  }

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Lista las ordenes de una sesion de mesa.',
  })
  listSessionOrders(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListOrdersQueryDto,
  ): Promise<OrderResponseDto[]> {
    return this.listSessionOrdersService.execute(authUser, query);
  }

  @Get('branch-ready-summary')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Resume por sesion de mesa cuantas ordenes de la sucursal estan listas y sin entregar. Solo lectura: la auto-entrega configurada por sucursal la aplica un proceso programado, salvo en sesiones de mesa virtual, y las ordenes que ya cumplieron el plazo no se cuentan.',
  })
  listBranchReadySummary(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListBranchReadySummaryQueryDto,
  ): Promise<BranchReadySummaryItemDto[]> {
    return this.listBranchReadySummaryService.execute(authUser, query);
  }

  @Get(':orderId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Retorna el detalle de una orden con items y tickets.',
  })
  getOrderDetail(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.getOrderDetailService.execute(authUser, orderId);
  }

  @Post(':orderId/deliver')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Marca como entregada una orden lista en todas sus estaciones, o solo los tickets de estacion indicados cuando la sucursal permite entrega parcial. Roles: admin, supervisor, cajero, mesero, cocina y barra. Si ya estaba entregada devuelve la orden sin cambios.',
  })
  deliverOrder(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: DeliverOrderDto,
  ): Promise<OrderResponseDto> {
    return this.deliverOrderService.execute(authUser, orderId, dto);
  }

  @Post(':orderId/cancel')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Anula una orden. Roles: admin, supervisor y cajero (el mesero avisa a caja); una orden en produccion solo la anula un supervisor o admin con reverso de cargos; una orden prepagada exige reembolso antes (REFUND_REQUIRED).',
  })
  cancelOrder(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelOrderDto,
  ): Promise<OrderResponseDto> {
    return this.cancelOrderService.execute(authUser, orderId, dto);
  }
}
