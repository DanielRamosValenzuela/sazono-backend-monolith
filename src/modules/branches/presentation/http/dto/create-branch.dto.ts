import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';
import { AUTO_DELIVER_MAX_MINUTES, QR_PAYMENT_MODES } from './branch.dto';

class CreateBranchSettingsDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  qrOrderingEnabled?: boolean;

  @ApiPropertyOptional({
    enum: QR_PAYMENT_MODES,
    example: 'prepaid_order',
    description:
      'Modo inicial de pago QR para la sucursal. Hoy solo existe prepaid_order.',
  })
  @IsOptional()
  @IsIn(QR_PAYMENT_MODES)
  qrPaymentMode?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  splitBillEnabled?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  partialDeliveryEnabled?: boolean;

  @ApiPropertyOptional({ nullable: true, example: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUTO_DELIVER_MAX_MINUTES)
  autoDeliverAfterMinutes?: number | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  tableAssignmentEnabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: 20000,
    description:
      'Tope diario en pesos por cajero para reembolsos en efectivo sin aprobacion de un administrador. Null (vacio) equivale a 0: todo reembolso de un cajero exige el PIN de un administrador. El ADMIN nunca tiene tope.',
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
    default: true,
    description:
      'Exige una caja abierta para cobrar en efectivo, mover efectivo y devolver efectivo. Las sucursales nuevas lo traen activado.',
  })
  @IsOptional()
  @IsBoolean()
  requireOpenCashSession?: boolean;
}

export class CreateBranchDto {
  @ApiProperty({ example: 'Providencia', maxLength: 120 })
  @TrimmedString({ max: 120 })
  name!: string;

  @ApiPropertyOptional({
    example: 'Av. Providencia 1234, Santiago',
    maxLength: 250,
  })
  @IsOptional()
  @TrimmedString({ max: 250, allowEmpty: true })
  address?: string;

  @ApiPropertyOptional({ type: CreateBranchSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateBranchSettingsDto)
  settings?: CreateBranchSettingsDto;
}

class CreateBranchSettingsResponseDto {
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
}

export class CreateBranchResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  address: string | null = null;

  @ApiProperty({ enum: Role, enumName: 'Role' })
  assignedRole!: Role;

  @ApiProperty({ type: CreateBranchSettingsResponseDto })
  settings!: CreateBranchSettingsResponseDto;
}
