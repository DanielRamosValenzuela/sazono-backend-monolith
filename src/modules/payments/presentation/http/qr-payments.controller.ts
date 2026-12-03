import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CreateBillSplitService } from '../../application/create-bill-split.service';
import { GetBillSplitParticipantService } from '../../application/get-bill-split-participant.service';
import { GetCurrentBillSplitService } from '../../application/get-current-bill-split.service';
import { GetQrBillService } from '../../application/get-qr-bill.service';
import { GetQrOrderPaymentStatusService } from '../../application/get-qr-order-payment-status.service';
import { GetQrPaymentConfigService } from '../../application/get-qr-payment-config.service';
import { PayBillSplitParticipantService } from '../../application/pay-bill-split-participant.service';
import { PayQrBillService } from '../../application/pay-qr-bill.service';
import { PayQrOrderService } from '../../application/pay-qr-order.service';
import { StartRedirectPaymentService } from '../../application/start-redirect-payment.service';
import {
  BillSplitParticipantDetailResponseDto,
  BillSplitResponseDto,
  BillSummaryResponseDto,
  CreateBillSplitDto,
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

@ApiTags('qr')
@Controller(buildVersionedControllerPath('qr'))
export class QrPaymentsController {
  constructor(
    private readonly payQrOrderService: PayQrOrderService,
    private readonly payQrBillService: PayQrBillService,
    private readonly getQrBillService: GetQrBillService,
    private readonly getQrOrderPaymentStatusService: GetQrOrderPaymentStatusService,
    private readonly getQrPaymentConfigService: GetQrPaymentConfigService,
    private readonly createBillSplitService: CreateBillSplitService,
    private readonly getCurrentBillSplitService: GetCurrentBillSplitService,
    private readonly payBillSplitParticipantService: PayBillSplitParticipantService,
    private readonly getBillSplitParticipantService: GetBillSplitParticipantService,
    private readonly startRedirectPaymentService: StartRedirectPaymentService,
  ) {}

  @Get('tables/:qrToken/bill')
  @ApiOperation({
    summary:
      'Retorna el saldo de la cuenta abierta de la mesa (o null si no hay cuenta). Endpoint publico.',
  })
  getQrBill(
    @Param('qrToken') qrToken: string,
  ): Promise<BillSummaryResponseDto | null> {
    return this.getQrBillService.execute(qrToken);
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
  @ApiOperation({
    summary:
      'Aprueba el prepago de una orden QR: carga la cuenta y enruta a estaciones. Endpoint publico.',
  })
  payQrOrder(
    @Param('qrToken') qrToken: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: PayQrOrderDto,
  ): Promise<PaymentResultResponseDto> {
    return this.payQrOrderService.execute(qrToken, orderId, dto);
  }

  @Post('tables/:qrToken/orders/:orderId/pay/redirect')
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
  @ApiOperation({
    summary:
      'Paga total o parcialmente la cuenta abierta de la mesa desde el QR. Endpoint publico.',
  })
  payQrBill(
    @Param('qrToken') qrToken: string,
    @Body() dto: PayQrBillDto,
  ): Promise<PaymentResultResponseDto> {
    return this.payQrBillService.execute(qrToken, dto);
  }

  @Post('tables/:qrToken/bill/payments/redirect')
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

  @Post('tables/:qrToken/bill/splits')
  @ApiOperation({
    summary:
      'Divide el saldo pendiente de la cuenta de la mesa entre participantes. Endpoint publico.',
  })
  createQrBillSplit(
    @Param('qrToken') qrToken: string,
    @Body() dto: CreateBillSplitDto,
  ): Promise<BillSplitResponseDto> {
    return this.createBillSplitService.executeForQrToken(qrToken, dto);
  }

  @Get('tables/:qrToken/bill/splits/current')
  @ApiOperation({
    summary: 'Retorna el split activo de la mesa, si existe. Endpoint publico.',
  })
  getCurrentQrBillSplit(
    @Param('qrToken') qrToken: string,
  ): Promise<BillSplitResponseDto | null> {
    return this.getCurrentBillSplitService.executeForQrToken(qrToken);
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
  @ApiOperation({
    summary:
      'Paga la parte pendiente de un participante del split usando su token. Endpoint publico.',
  })
  payBillSplitParticipant(
    @Param('participantToken') participantToken: string,
    @Body() dto: PayBillSplitParticipantDto,
  ): Promise<PaymentResultResponseDto> {
    return this.payBillSplitParticipantService.execute(participantToken, dto);
  }

  @Post('split-participants/:participantToken/pay/redirect')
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
