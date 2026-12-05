import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  BillStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentGatewayProvider,
  PaymentMethod,
  PaymentStatus,
} from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CLP_AMOUNT_MESSAGE,
  CLP_AMOUNT_PATTERN,
  CLP_TIP_MESSAGE,
  CLP_TIP_PATTERN,
} from '../../../domain/clp-amount';
import { CONFIRM_REDIRECT_FAILURE_CODES } from '../../../domain/redirect-failure-reasons';
import type { ConfirmRedirectFailureCode } from '../../../domain/redirect-failure-reasons';

export class PayQrOrderDto {
  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la cuenta.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;

  @ApiPropertyOptional({
    description:
      'Token de tarjeta generado por MercadoPago.js en el navegador. Si se envia, se intenta cobrar de verdad con la pasarela conectada del restaurante.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cardToken?: string;

  @ApiPropertyOptional({ example: 'visa' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentMethodId?: string;

  @ApiPropertyOptional({ example: 'credit_card' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentTypeId?: string;

  @ApiPropertyOptional({
    description: 'Identificador del banco emisor de la tarjeta.',
  })
  @IsOptional()
  @IsNumberString()
  issuerId?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  installments?: number;

  @ApiPropertyOptional({ example: 'cliente@correo.cl' })
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  payerEmail?: string;
}

export class PayBillDto {
  @ApiProperty({
    example: '11800',
    description: 'Monto a pagar contra el saldo pendiente de la cuenta.',
  })
  @Matches(CLP_AMOUNT_PATTERN, { message: CLP_AMOUNT_MESSAGE })
  amount!: string;

  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la cuenta.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;
}

export const MANUAL_PAYMENT_METHODS = [
  PaymentMethod.CASH,
  PaymentMethod.CREDIT_CARD,
  PaymentMethod.DEBIT_CARD,
  PaymentMethod.TRANSFER,
  PaymentMethod.VOUCHER,
  PaymentMethod.MACH,
  PaymentMethod.OTHER,
] as const;

export class PayStaffBillDto extends PayBillDto {
  @ApiPropertyOptional({
    enum: MANUAL_PAYMENT_METHODS,
    enumName: 'ManualPaymentMethod',
    default: PaymentMethod.CASH,
    description:
      'Medio con el que el cliente pago en caja. Si se omite se registra como efectivo.',
  })
  @IsOptional()
  @IsIn(MANUAL_PAYMENT_METHODS)
  paymentMethod?: (typeof MANUAL_PAYMENT_METHODS)[number];
}

export class PayQrBillDto extends PayBillDto {
  @ApiPropertyOptional({
    description:
      'Token de tarjeta generado por MercadoPago.js en el navegador. Si se envia, se intenta cobrar de verdad con la pasarela conectada del restaurante.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cardToken?: string;

  @ApiPropertyOptional({ example: 'visa' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentMethodId?: string;

  @ApiPropertyOptional({ example: 'credit_card' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentTypeId?: string;

  @ApiPropertyOptional({
    description: 'Identificador del banco emisor de la tarjeta.',
  })
  @IsOptional()
  @IsNumberString()
  issuerId?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  installments?: number;

  @ApiPropertyOptional({ example: 'cliente@correo.cl' })
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  payerEmail?: string;
}

export class BillSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  status!: BillStatus;

  @ApiProperty({ example: '23600' })
  subtotalAmount!: string;

  @ApiProperty({ example: '0' })
  discountAmount!: string;

  @ApiProperty({ example: '1000' })
  tipAmount!: string;

  @ApiProperty({ example: '24600' })
  totalAmount!: string;

  @ApiProperty({ example: '0' })
  remainingAmount!: string;
}

class PaidOrderSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  status!: OrderStatus;
}

export class PaymentResultResponseDto {
  @ApiProperty({ format: 'uuid' })
  paymentId!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ example: '12800' })
  amount!: string;

  @ApiProperty({ example: 'CLP' })
  currency!: string;

  @ApiProperty({ example: 'MANUAL' })
  provider!: string;

  @ApiProperty({ nullable: true, required: false })
  providerReference!: string | null;

  @ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
  status!: PaymentStatus;

  @ApiProperty({ nullable: true, required: false })
  paidAt!: string | null;

  @ApiProperty({ type: BillSummaryResponseDto })
  bill!: BillSummaryResponseDto;

  @ApiProperty({
    type: PaidOrderSummaryResponseDto,
    nullable: true,
    required: false,
  })
  order!: PaidOrderSummaryResponseDto | null;
}

export class CreateBillSplitParticipantDto {
  @ApiPropertyOptional({ example: 'Ana' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  displayName?: string;

  @ApiProperty({
    example: '11800',
    description: 'Parte del saldo pendiente asignada a este participante.',
  })
  @Matches(CLP_AMOUNT_PATTERN, { message: CLP_AMOUNT_MESSAGE })
  amount!: string;
}

export class CreateBillSplitDto {
  @ApiProperty({ type: [CreateBillSplitParticipantDto] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CreateBillSplitParticipantDto)
  participants!: CreateBillSplitParticipantDto[];
}

export class PayBillSplitParticipantDto {
  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la cuenta.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;

  @ApiPropertyOptional({
    description:
      'Token de tarjeta generado por MercadoPago.js en el navegador. Si se envia, se intenta cobrar de verdad con la pasarela conectada del restaurante.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cardToken?: string;

  @ApiPropertyOptional({ example: 'visa' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentMethodId?: string;

  @ApiPropertyOptional({ example: 'credit_card' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentTypeId?: string;

  @ApiPropertyOptional({
    description: 'Identificador del banco emisor de la tarjeta.',
  })
  @IsOptional()
  @IsNumberString()
  issuerId?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  installments?: number;

  @ApiPropertyOptional({ example: 'cliente@correo.cl' })
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  payerEmail?: string;
}

class BillSplitParticipantResponseDto {
  @ApiProperty({ format: 'uuid' })
  participantId!: string;

  @ApiProperty({
    description: 'Token con el que el participante paga su parte desde QR.',
  })
  participantToken!: string;

  @ApiProperty({ nullable: true, required: false })
  displayName!: string | null;

  @ApiProperty({ example: '11800' })
  allocatedAmount!: string;

  @ApiProperty({ example: '0' })
  paidAmount!: string;

  @ApiProperty({
    enum: BillSplitParticipantStatus,
    enumName: 'BillSplitParticipantStatus',
  })
  status!: BillSplitParticipantStatus;
}

export class BillSplitParticipantItemResponseDto {
  @ApiProperty()
  description!: string;

  @ApiProperty({ example: 1 })
  quantity!: number;

  @ApiProperty({ example: '9000' })
  amount!: string;
}

export class BillSplitParticipantDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  participantId!: string;

  @ApiProperty({ enum: BillSplitMode, enumName: 'BillSplitMode' })
  splitMode!: BillSplitMode;

  @ApiProperty({
    type: [BillSplitParticipantItemResponseDto],
    description: 'Productos reservados para esta parte; vacío salvo BY_ITEM.',
  })
  items!: BillSplitParticipantItemResponseDto[];

  @ApiProperty({ nullable: true, required: false })
  displayName!: string | null;

  @ApiProperty({ example: '11800' })
  allocatedAmount!: string;

  @ApiProperty({ example: '0' })
  paidAmount!: string;

  @ApiProperty({
    enum: BillSplitParticipantStatus,
    enumName: 'BillSplitParticipantStatus',
  })
  status!: BillSplitParticipantStatus;

  @ApiProperty({ example: 'CLP' })
  currency!: string;

  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  billStatus!: BillStatus;

  @ApiProperty({ type: String, nullable: true, example: 'Bistro Sazono' })
  restaurantName!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Providencia' })
  branchName!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'M01',
    description:
      'Codigo de la mesa; null cuando la cuenta es de una mesa virtual de mostrador.',
  })
  tableLabel!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '35400',
    description: 'Total de la cuenta que se esta dividiendo.',
  })
  billTotal!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '11800',
    description:
      'Lo que ya se pago de la cuenta completa (total menos saldo), sin contar propinas.',
  })
  groupPaidAmount!: string | null;

  @ApiProperty({
    example: '11800',
    description:
      'Monto que el participante puede pagar ahora: su parte pendiente sin superar el saldo real de la cuenta.',
  })
  payableAmount!: string;

  @ApiProperty({
    description:
      'true cuando la parte pendiente del participante supera el saldo de la cuenta (la cuenta cambió después de dividirla); el pago se rechaza con SPLIT_OUT_OF_SYNC.',
  })
  outOfSync!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-04T21:30:00.000Z',
    description:
      'Fecha y hora del último pago aprobado del participante; null mientras no tenga pagos.',
  })
  paidAt!: string | null;

  @ApiProperty({
    example: '0',
    description:
      'Suma de las propinas de los pagos aprobados del participante, en CLP.',
  })
  tipAmount!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Referencia del último pago aprobado, solo cuando se pagó con Mercado Pago; null en los demás casos.',
  })
  paymentReference!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'a1b2c3d4',
    description:
      'Últimos 8 caracteres del id del último pago aprobado; el personal lo encuentra en reembolsos.',
  })
  receiptCode!: string | null;

  @ApiProperty({
    type: () => [QrPaymentConfigOptionResponseDto],
    description:
      'Pasarelas conectadas y disponibles para pagar, ordenadas por prioridad. Vacio si el participante solo puede pagar de forma manual.',
  })
  options!: QrPaymentConfigOptionResponseDto[];

  @ApiPropertyOptional({
    example: 10,
    description:
      'Propina sugerida (porcentaje) de la sucursal, la misma que entrega la configuracion de pago QR. Se omite si el servidor aún no la tiene configurada.',
  })
  tipDefaultPercent?: number;

  @ApiPropertyOptional({
    type: [Number],
    example: [0, 5, 10],
    description:
      'Botones de propina (porcentajes) de la sucursal, los mismos que entrega la configuracion de pago QR.',
  })
  tipPresets?: number[];
}

export class BillSplitResponseDto {
  @ApiProperty({ format: 'uuid' })
  billSplitId!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ enum: BillSplitMode, enumName: 'BillSplitMode' })
  splitMode!: BillSplitMode;

  @ApiProperty({ enum: BillSplitStatus, enumName: 'BillSplitStatus' })
  status!: BillSplitStatus;

  @ApiProperty({ enum: ['DINER', 'STAFF'] })
  createdBySource!: string;

  @ApiProperty({ type: [BillSplitParticipantResponseDto] })
  participants!: BillSplitParticipantResponseDto[];
}

export class PaymentSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  paymentId!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ example: '12800' })
  amount!: string;

  @ApiProperty({ example: 'CLP' })
  currency!: string;

  @ApiProperty({ example: 'MANUAL' })
  provider!: string;

  @ApiProperty({ nullable: true, required: false })
  providerReference!: string | null;

  @ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
  status!: PaymentStatus;

  @ApiProperty({ nullable: true, required: false })
  paidAt!: string | null;

  @ApiProperty()
  createdAt!: string;
}

export class QrOrderPaymentStatusResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  orderStatus!: OrderStatus;

  @ApiProperty({
    enum: PaymentAttemptStatus,
    enumName: 'PaymentAttemptStatus',
    nullable: true,
    required: false,
  })
  attemptStatus!: PaymentAttemptStatus | null;

  @ApiProperty({
    enum: PaymentStatus,
    enumName: 'PaymentStatus',
    nullable: true,
    required: false,
  })
  paymentStatus!: PaymentStatus | null;

  @ApiProperty({ nullable: true, required: false })
  providerReference!: string | null;

  @ApiProperty({ nullable: true, required: false })
  failureReason!: string | null;

  @ApiProperty()
  updatedAt!: string;
}

export class QrPaymentConfigOptionResponseDto {
  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
  })
  provider!: PaymentGatewayProvider;

  @ApiProperty({
    enum: ['embedded', 'redirect'],
    description:
      'embedded: se cobra con un SDK en el navegador. redirect: hay que enviar al cliente a una URL externa.',
  })
  checkoutMode!: 'embedded' | 'redirect';

  @ApiPropertyOptional({
    description:
      'Llave publica de la pasarela, segura para usar en el navegador. Solo aplica a pasarelas embedded.',
  })
  publicKey?: string;

  @ApiProperty({ example: 'sandbox' })
  environment!: string;

  @ApiProperty({
    description:
      'true para la opcion de mayor prioridad de visualizacion del restaurante.',
  })
  isPreferred!: boolean;
}

export class QrPaymentConfigResponseDto {
  @ApiProperty({
    type: [QrPaymentConfigOptionResponseDto],
    description:
      'Pasarelas conectadas y disponibles para pagar, ordenadas por prioridad. Vacio si el pago QR solo puede registrarse manualmente.',
  })
  options!: QrPaymentConfigOptionResponseDto[];

  @ApiPropertyOptional({
    example: 10,
    description:
      'Propina sugerida (porcentaje) que el pago QR deja preseleccionada. Se omite si el servidor aún no la tiene configurada.',
  })
  tipDefaultPercent?: number;

  @ApiPropertyOptional({
    type: [Number],
    example: [0, 5, 10],
    description: 'Botones de propina (porcentajes) que ve el comensal.',
  })
  tipPresets?: number[];
}

export class StartRedirectOrderPaymentDto {
  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
    description:
      'Pasarela de redireccion elegida por el cliente entre las que devuelve GET .../payment-config.',
  })
  @IsEnum(PaymentGatewayProvider)
  provider!: PaymentGatewayProvider;

  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la orden.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;
}

export class StartRedirectBillPaymentDto {
  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
    description:
      'Pasarela de redireccion elegida por el cliente entre las que devuelve GET .../payment-config.',
  })
  @IsEnum(PaymentGatewayProvider)
  provider!: PaymentGatewayProvider;

  @ApiProperty({
    example: '11800',
    description: 'Monto a pagar contra el saldo pendiente de la cuenta.',
  })
  @Matches(CLP_AMOUNT_PATTERN, { message: CLP_AMOUNT_MESSAGE })
  amount!: string;

  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la cuenta.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;
}

export class StartRedirectSplitParticipantPaymentDto {
  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
    description:
      'Pasarela de redireccion elegida por el cliente entre las que devuelve GET .../payment-config.',
  })
  @IsEnum(PaymentGatewayProvider)
  provider!: PaymentGatewayProvider;

  @ApiPropertyOptional({
    example: '1000',
    description: 'Propina opcional que se suma al total de la cuenta.',
  })
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
  tipAmount?: string;
}

export class RedirectPaymentResponseDto {
  @ApiProperty({ format: 'uuid' })
  attemptId!: string;

  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
  })
  provider!: PaymentGatewayProvider;

  @ApiProperty({
    description: 'URL de la pasarela a la que hay que enviar el form-POST.',
  })
  redirectUrl!: string;

  @ApiProperty({ enum: ['POST'] })
  method!: 'POST';

  @ApiProperty({
    type: Object,
    description: 'Campos que hay que enviar en el form-POST de redireccion.',
  })
  fields!: Record<string, string>;

  @ApiProperty({
    description: 'Momento en que expira la sesion de pago de la pasarela.',
  })
  expiresAt!: string;
}

export class ConfirmRedirectContextResponseDto {
  @ApiProperty({
    enum: ['ORDER', 'BILL', 'SPLIT_PARTICIPANT'],
    description:
      'Qué se estaba pagando: un pedido, la cuenta o la parte de un participante.',
  })
  kind!: 'ORDER' | 'BILL' | 'SPLIT_PARTICIPANT';

  @ApiProperty({ example: 'Bistro Sazono' })
  restaurantName!: string;

  @ApiProperty({ example: 'Providencia' })
  branchName!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'M01',
    description:
      'Código de la mesa; null cuando la cuenta es de una mesa virtual de mostrador.',
  })
  tableLabel!: string | null;
}

export class ConfirmRedirectPaymentResponseDto {
  @ApiProperty({ enum: ['APPROVED', 'REJECTED', 'ABORTED', 'TIMEOUT'] })
  status!: 'APPROVED' | 'REJECTED' | 'ABORTED' | 'TIMEOUT';

  @ApiPropertyOptional({ type: PaymentResultResponseDto, nullable: true })
  payment!: PaymentResultResponseDto | null;

  @ApiPropertyOptional({ nullable: true })
  failureReason?: string;

  @ApiPropertyOptional({
    enum: CONFIRM_REDIRECT_FAILURE_CODES,
    description:
      'Código estable del motivo cuando status no es APPROVED. La interfaz elige el texto por este código y no por failureReason.',
  })
  failureCode?: ConfirmRedirectFailureCode;

  @ApiPropertyOptional({
    type: ConfirmRedirectContextResponseDto,
    nullable: true,
    description:
      'Local, sucursal y mesa del intento de pago. null cuando no hay un intento asociado al token.',
  })
  context?: ConfirmRedirectContextResponseDto | null;
}
