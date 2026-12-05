import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BranchStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

export const QR_PAYMENT_MODES = ['prepaid_order'] as const;
export const AUTO_DELIVER_MAX_MINUTES = 1440;

class UpdateBranchSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  qrOrderingEnabled?: boolean;

  @ApiPropertyOptional({
    enum: QR_PAYMENT_MODES,
    example: 'prepaid_order',
    description:
      'Modo de pago QR de la sucursal. Hoy solo existe prepaid_order: el comensal paga al pedir.',
  })
  @IsOptional()
  @IsIn(QR_PAYMENT_MODES)
  qrPaymentMode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  splitBillEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  partialDeliveryEnabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: 5,
    description:
      'Minutos tras los cuales un pedido listo se marca entregado automaticamente. Null desactiva la auto-entrega (requiere confirmacion manual).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUTO_DELIVER_MAX_MINUTES)
  autoDeliverAfterMinutes?: number | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'Activa la asignacion formal de mesas a un mesero especifico. Desactivado, el mesero que abrio la mesa sigue siendo la unica referencia (comportamiento historico).',
  })
  @IsOptional()
  @IsBoolean()
  tableAssignmentEnabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: 20000,
    description:
      'Tope diario en pesos por cajero para reembolsos en efectivo sin aprobacion de un administrador. Null desactiva el tope.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999999999)
  cashierRefundLimit?: number | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'Valor inicial de Reembolsar propina cuando el reembolso no lo indica.',
  })
  @IsOptional()
  @IsBoolean()
  refundTipDefault?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: 10,
    description:
      'Descuento acumulado de la cuenta (en porcentaje) sobre el cual se exige el PIN de un administrador. Null desactiva este umbral.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountApprovalPercent?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 5000,
    description:
      'Descuento acumulado de la cuenta (en pesos) sobre el cual se exige el PIN de un administrador. Null desactiva este umbral.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999999999)
  discountApprovalAmount?: number | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'Exige una caja abierta para cobrar en efectivo, mover efectivo y devolver efectivo.',
  })
  @IsOptional()
  @IsBoolean()
  requireOpenCashSession?: boolean;

  @ApiPropertyOptional({
    example: 4,
    description:
      'Hora local (0 a 23) en que empieza el dia de negocio para numerar comandas. Con 4, de 04:00 a 03:59 es un dia.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  businessDayStartHour?: number;

  @ApiPropertyOptional({
    example: 10,
    description:
      'Propina sugerida (porcentaje 0 a 30) que sale preseleccionada al pagar por QR. 0 deja la propina en cero.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30)
  tipDefaultPercent?: number;

  @ApiPropertyOptional({
    type: [Number],
    example: [0, 5, 10, 15],
    description:
      'Botones de propina (porcentajes 0 a 30, entre 1 y 6 valores distintos) que ve el comensal al pagar por QR.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(30, { each: true })
  tipPresets?: number[];
}

export class UpdateBranchDto {
  @ApiPropertyOptional({ example: 'Providencia', maxLength: 120 })
  @IsOptional()
  @TrimmedString({ max: 120 })
  name?: string;

  @ApiPropertyOptional({
    example: 'Av. Providencia 1234, Santiago',
    nullable: true,
    maxLength: 250,
  })
  @IsOptional()
  @TrimmedString({ max: 250, allowEmpty: true })
  address?: string | null;

  @ApiPropertyOptional({ enum: BranchStatus, enumName: 'BranchStatus' })
  @IsOptional()
  @IsEnum(BranchStatus)
  status?: BranchStatus;

  @ApiPropertyOptional({
    type: UpdateBranchSettingsDto,
    description:
      'Merge parcial: solo se actualizan los campos de settings enviados.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateBranchSettingsDto)
  settings?: UpdateBranchSettingsDto;
}

class BranchSettingsResponseDto {
  @ApiProperty()
  qrOrderingEnabled!: boolean;

  @ApiProperty()
  qrPaymentMode!: string;

  @ApiProperty()
  splitBillEnabled!: boolean;

  @ApiProperty()
  partialDeliveryEnabled!: boolean;

  @ApiProperty({ nullable: true, required: false })
  autoDeliverAfterMinutes!: number | null;

  @ApiProperty()
  tableAssignmentEnabled!: boolean;

  @ApiProperty({ nullable: true, required: false })
  cashierRefundLimit!: string | null;

  @ApiProperty()
  refundTipDefault!: boolean;

  @ApiProperty({ nullable: true, required: false })
  discountApprovalPercent!: string | null;

  @ApiProperty({ nullable: true, required: false })
  discountApprovalAmount!: string | null;

  @ApiProperty()
  requireOpenCashSession!: boolean;

  @ApiProperty({ example: 4 })
  businessDayStartHour!: number;

  @ApiProperty({
    example: 'America/Santiago',
    description:
      'Zona horaria IANA del restaurante, solo lectura. Define el calendario de reportes, Z diario y numeracion de comandas.',
  })
  timeZone!: string;

  @ApiPropertyOptional({
    example: 0,
    description:
      'Propina sugerida preseleccionada en el pago QR. Se omite si el servidor aún no tiene la columna.',
  })
  tipDefaultPercent?: number;

  @ApiPropertyOptional({ type: [Number], example: [0, 5, 10] })
  tipPresets?: number[];
}

export class BranchResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  address: string | null = null;

  @ApiProperty({ enum: BranchStatus, enumName: 'BranchStatus' })
  status!: BranchStatus;

  @ApiProperty({ type: BranchSettingsResponseDto })
  settings!: BranchSettingsResponseDto;
}
