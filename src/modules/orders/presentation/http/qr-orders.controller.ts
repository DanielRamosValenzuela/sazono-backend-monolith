import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CancelQrOrderService } from '../../application/cancel-qr-order.service';
import { CreateQrOrderService } from '../../application/create-qr-order.service';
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
  @ApiOperation({
    summary:
      'Crea una orden prepago desde el QR de la mesa. Queda en AWAITING_PAYMENT hasta aprobar el pago. Endpoint publico.',
  })
  createQrOrder(
    @Param('qrToken') qrToken: string,
    @Body() dto: CreateQrOrderDto,
  ): Promise<QrOrderResponseDto> {
    return this.createQrOrderService.execute(qrToken, dto);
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
