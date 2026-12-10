import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { QR_TOKEN_THROTTLE } from '../../../../common/http/qr-token-throttle-tracker';
import { CancelQrOrderService } from '../../application/cancel-qr-order.service';
import { CreateQrOrderService } from '../../application/create-qr-order.service';
import { parseOrderIdempotencyKey } from '../../application/order-idempotency';
import { ListQrSessionOrdersService } from '../../application/list-qr-session-orders.service';
import { CreateQrOrderDto, QrOrderResponseDto } from './dto/orders.dto';

@ApiTags('qr')
@Controller(buildVersionedControllerPath('qr'))
export class QrOrdersController {
  constructor(
    private readonly createQrOrderService: CreateQrOrderService,
    private readonly listQrSessionOrdersService: ListQrSessionOrdersService,
    private readonly cancelQrOrderService: CancelQrOrderService,
  ) {}

  @Post('tables/:qrToken/orders')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Crea una orden prepago desde el QR de la mesa. Queda en AWAITING_PAYMENT hasta aprobar el pago. El header Idempotency-Key es opcional: con la misma clave y el mismo pedido un reintento devuelve la orden ya creada; con la misma clave y otro pedido responde 409 IDEMPOTENCY_KEY_REUSED. Si la sesion de la mesa ya tiene 10 ordenes sin pagar responde 409 QR_PENDING_ORDERS_LIMIT. Endpoint publico.',
  })
  createQrOrder(
    @Param('qrToken') qrToken: string,
    @Body() dto: CreateQrOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QrOrderResponseDto> {
    return this.createQrOrderService.execute(
      qrToken,
      dto,
      parseOrderIdempotencyKey(idempotencyKey),
    );
  }

  @Get('tables/:qrToken/orders')
  @ApiOperation({
    summary:
      'Lista las ordenes de la sesion activa de la mesa del QR. Endpoint publico.',
  })
  listQrSessionOrders(
    @Param('qrToken') qrToken: string,
  ): Promise<QrOrderResponseDto[]> {
    return this.listQrSessionOrdersService.execute(qrToken);
  }

  @Post('tables/:qrToken/orders/:orderId/cancel')
  @ApiOperation({
    summary:
      'Cancela una orden QR que sigue pendiente de pago (AWAITING_PAYMENT o PAYMENT_FAILED) y libera la mesa si no queda nada mas en ella. Responde 409 con code ORDER_NOT_CANCELLABLE si la orden ya no esta pendiente de pago y PAYMENT_IN_PROGRESS si hay un pago en curso. Endpoint publico.',
  })
  cancelQrOrder(
    @Param('qrToken') qrToken: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<QrOrderResponseDto> {
    return this.cancelQrOrderService.execute(qrToken, orderId);
  }
}
