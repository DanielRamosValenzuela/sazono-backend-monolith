import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { QR_TOKEN_THROTTLE } from '../../../../common/http/qr-token-throttle-tracker';
import { CancelBillSplitService } from '../../application/cancel-bill-split.service';
import { CreateDinerBillSplitService } from '../../application/create-diner-bill-split.service';
import { GetBillSplitParticipantService } from '../../application/get-bill-split-participant.service';
import { GetQrBillService } from '../../application/get-qr-bill.service';
import { GetQrBillSplitService } from '../../application/get-qr-bill-split.service';
import {
  PAYMENT_IDEMPOTENCY_KEY_PATTERN,
  parsePaymentIdempotencyKey,
} from '../../application/idempotent-payment';
import { GetQrOrderPaymentStatusService } from '../../application/get-qr-order-payment-status.service';
import { GetQrPaymentConfigService } from '../../application/get-qr-payment-config.service';
import { PayBillSplitParticipantService } from '../../application/pay-bill-split-participant.service';
import { PayQrBillService } from '../../application/pay-qr-bill.service';
import { PayQrOrderService } from '../../application/pay-qr-order.service';
import { StartRedirectPaymentService } from '../../application/start-redirect-payment.service';
import {
  CreateDinerBillSplitDto,
  DinerBillSplitResponseDto,
  QrBillItemsResponseDto,
  QrBillSummaryResponseDto,
} from './dto/diner-split.dto';
import {
  BillSplitParticipantDetailResponseDto,
  PayBillSplitParticipantDto,
  PayQrBillDto,
  PayQrOrderDto,
  PaymentResultResponseDto,
  QrOrderPaymentStatusResponseDto,
  QrPaymentConfigResponseDto,
  RedirectPaymentResponseDto,
  StartRedirectBillPaymentDto,
  StartRedirectOrderPaymentDto,
  StartRedirectSplitParticipantPaymentDto,
} from './dto/payments.dto';
import { readRequestMeta } from './request-meta';

const IDEMPOTENCY_KEY_HEADER = {
  name: 'Idempotency-Key',
  required: false,
  description:
    'Clave de reintento de la intencion de pago (8 a 100 caracteres: letras, numeros, punto, guion, guion bajo o dos puntos). Con la misma clave, un reintento tras un pago aprobado devuelve el pago original sin volver a cobrar.',
};

@ApiTags('qr')
@Controller(buildVersionedControllerPath('qr'))
export class QrPaymentsController {
  constructor(
    private readonly payQrOrderService: PayQrOrderService,
    private readonly payQrBillService: PayQrBillService,
    private readonly getQrBillService: GetQrBillService,
    private readonly getQrOrderPaymentStatusService: GetQrOrderPaymentStatusService,
    private readonly getQrPaymentConfigService: GetQrPaymentConfigService,
    private readonly payBillSplitParticipantService: PayBillSplitParticipantService,
    private readonly getBillSplitParticipantService: GetBillSplitParticipantService,
    private readonly startRedirectPaymentService: StartRedirectPaymentService,
    private readonly getQrBillSplitService: GetQrBillSplitService,
    private readonly createDinerBillSplitService: CreateDinerBillSplitService,
    private readonly cancelBillSplitService: CancelBillSplitService,
  ) {}

  @Get('tables/:qrToken/bill')
  @ApiOperation({
    summary:
      'Retorna el saldo de la cuenta abierta de la mesa (o null si no hay cuenta). Endpoint publico.',
  })
  getQrBill(
    @Param('qrToken') qrToken: string,
  ): Promise<QrBillSummaryResponseDto | null> {
    return this.getQrBillService.execute(qrToken);
  }

  @Get('tables/:qrToken/bill/items')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Lista los productos de la cuenta abierta que aun se pueden elegir para pagar solo lo propio, con la cantidad disponible y el monto por cantidad. Endpoint publico.',
  })
  getQrBillItems(
    @Param('qrToken') qrToken: string,
  ): Promise<QrBillItemsResponseDto> {
    return this.getQrBillSplitService.executeItems(qrToken);
  }

  @Get('tables/:qrToken/bill/splits/current')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Retorna la division activa de la cuenta de la mesa con los enlaces de pago de las partes pendientes (o null). Endpoint publico.',
  })
  getQrCurrentSplit(
    @Param('qrToken') qrToken: string,
  ): Promise<DinerBillSplitResponseDto | null> {
    return this.getQrBillSplitService.executeCurrent(qrToken);
  }

  @Post('tables/:qrToken/bill/splits')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Crea una division de la cuenta iniciada por un comensal: partes iguales o productos elegidos. El header Idempotency-Key es opcional y hace seguro el reintento. Endpoint publico.',
  })
  createQrSplit(
    @Param('qrToken') qrToken: string,
    @Body() dto: CreateDinerBillSplitDto,
    @Req() request: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<DinerBillSplitResponseDto> {
    if (
      idempotencyKey !== undefined &&
      !PAYMENT_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
    ) {
      throw new BadRequestException({
        message:
          'Idempotency-Key debe tener entre 8 y 100 caracteres: letras, números, punto, guion, guion bajo o dos puntos.',
        code: 'SPLIT_IDEMPOTENCY_KEY_INVALID',
      });
    }

    return this.createDinerBillSplitService.execute(
      qrToken,
      dto,
      idempotencyKey,
      readRequestMeta(request),
    );
  }

  @Post('tables/:qrToken/bill/splits/current/cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Cancela la division activa de la cuenta si la creo un comensal; las partes pagadas se conservan. Endpoint publico.',
  })
  cancelQrSplit(
    @Param('qrToken') qrToken: string,
    @Req() request: Request,
  ): Promise<DinerBillSplitResponseDto> {
    return this.cancelBillSplitService.executeForDiner(
      qrToken,
      readRequestMeta(request),
    );
  }

  @Get('tables/:qrToken/payment-config')
  @ApiOperation({
    summary:
      'Retorna si hay una pasarela de pago conectada para la mesa y su llave publica. Endpoint publico.',
  })
  getQrPaymentConfig(
    @Param('qrToken') qrToken: string,
  ): Promise<QrPaymentConfigResponseDto> {
    return this.getQrPaymentConfigService.execute(qrToken);
  }

  @Get('tables/:qrToken/orders/:orderId/payment-status')
  @ApiOperation({
    summary:
      'Consulta el estado del ultimo intento de pago de una orden QR (para polling desde el navegador). Endpoint publico.',
  })
  getQrOrderPaymentStatus(
    @Param('qrToken') qrToken: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<QrOrderPaymentStatusResponseDto> {
    return this.getQrOrderPaymentStatusService.execute(qrToken, orderId);
  }

  @Post('tables/:qrToken/orders/:orderId/pay')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Aprueba el prepago de una orden QR: carga la cuenta y enruta a estaciones. Endpoint publico.',
  })
  @ApiHeader(IDEMPOTENCY_KEY_HEADER)
  payQrOrder(
    @Param('qrToken') qrToken: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: PayQrOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    return this.payQrOrderService.execute(
      qrToken,
      orderId,
      dto,
      parsePaymentIdempotencyKey(idempotencyKey),
    );
  }

  @Post('tables/:qrToken/orders/:orderId/pay/redirect')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Inicia el prepago de una orden QR con una pasarela de redireccion (ej. Transbank Webpay). Devuelve los datos para el form-POST hacia la pasarela. Endpoint publico.',
  })
  startQrOrderRedirectPayment(
    @Param('qrToken') qrToken: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: StartRedirectOrderPaymentDto,
  ): Promise<RedirectPaymentResponseDto> {
    return this.startRedirectPaymentService.startForQrOrder(
      qrToken,
      orderId,
      dto,
    );
  }

  @Post('tables/:qrToken/bill/payments')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Paga total o parcialmente la cuenta abierta de la mesa desde el QR. Endpoint publico.',
  })
  @ApiHeader(IDEMPOTENCY_KEY_HEADER)
  payQrBill(
    @Param('qrToken') qrToken: string,
    @Body() dto: PayQrBillDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    return this.payQrBillService.execute(
      qrToken,
      dto,
      parsePaymentIdempotencyKey(idempotencyKey),
    );
  }

  @Post('tables/:qrToken/bill/payments/redirect')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Inicia el pago de la cuenta abierta de la mesa con una pasarela de redireccion (ej. Transbank Webpay). Devuelve los datos para el form-POST hacia la pasarela. Endpoint publico.',
  })
  startQrBillRedirectPayment(
    @Param('qrToken') qrToken: string,
    @Body() dto: StartRedirectBillPaymentDto,
  ): Promise<RedirectPaymentResponseDto> {
    return this.startRedirectPaymentService.startForQrBill(qrToken, dto);
  }

  @Get('split-participants/:participantToken')
  @ApiOperation({
    summary:
      'Retorna el detalle de un participante del split (cuanto debe, cuanto pago). Endpoint publico.',
  })
  getBillSplitParticipant(
    @Param('participantToken') participantToken: string,
  ): Promise<BillSplitParticipantDetailResponseDto> {
    return this.getBillSplitParticipantService.execute(participantToken);
  }

  @Post('split-participants/:participantToken/pay')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Paga la parte pendiente de un participante del split usando su token. Endpoint publico.',
  })
  @ApiHeader(IDEMPOTENCY_KEY_HEADER)
  payBillSplitParticipant(
    @Param('participantToken') participantToken: string,
    @Body() dto: PayBillSplitParticipantDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    return this.payBillSplitParticipantService.execute(
      participantToken,
      dto,
      parsePaymentIdempotencyKey(idempotencyKey),
    );
  }

  @Post('split-participants/:participantToken/pay/redirect')
  @Throttle(QR_TOKEN_THROTTLE)
  @ApiOperation({
    summary:
      'Inicia el pago de la parte pendiente de un participante del split con una pasarela de redireccion (ej. Transbank Webpay). Devuelve los datos para el form-POST hacia la pasarela. Endpoint publico.',
  })
  startSplitParticipantRedirectPayment(
    @Param('participantToken') participantToken: string,
    @Body() dto: StartRedirectSplitParticipantPaymentDto,
  ): Promise<RedirectPaymentResponseDto> {
    return this.startRedirectPaymentService.startForSplitParticipant(
      participantToken,
      dto,
    );
  }
}
