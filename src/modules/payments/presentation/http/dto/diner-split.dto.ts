import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DINER_SPLIT_MAX_PEOPLE } from '../../../application/bill-split-allocation';
import {
  DINER_SPLIT_MODES,
  type DinerSplitMode,
} from '../../../domain/bill-split-source';
import { BillSummaryResponseDto } from './payments.dto';

const keepRawValue = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => obj[key];

export class DinerSplitItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  billItemId!: string;

  @ApiProperty({ minimum: 1, maximum: 99, example: 1 })
  @Transform(keepRawValue)
  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;
}

export class CreateDinerBillSplitDto {
  @ApiProperty({
    enum: DINER_SPLIT_MODES,
    description:
      'EQUAL divide el saldo en partes iguales (people); ITEMS reserva los productos elegidos (items) y deja el resto en otra parte.',
  })
  @IsIn(DINER_SPLIT_MODES)
  mode!: DinerSplitMode;

  @ApiPropertyOptional({
    minimum: 2,
    maximum: 10,
    example: 3,
    description: 'Solo con mode EQUAL.',
  })
  @ValidateIf((dto: CreateDinerBillSplitDto) => dto.mode === 'EQUAL')
  @Transform(keepRawValue)
  @IsInt()
  @Min(2)
  @Max(DINER_SPLIT_MAX_PEOPLE)
  people?: number;

  @ApiPropertyOptional({
    type: [DinerSplitItemDto],
    description: 'Solo con mode ITEMS: de 1 a 50 productos de la cuenta.',
  })
  @ValidateIf((dto: CreateDinerBillSplitDto) => dto.mode === 'ITEMS')
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => DinerSplitItemDto)
  items?: DinerSplitItemDto[];

  @ApiPropertyOptional({
    default: false,
    description:
      'true reemplaza la división activa si la creó un comensal y no hay un pago en curso.',
  })
  @IsOptional()
  @Transform(keepRawValue)
  @IsBoolean()
  replaceActive?: boolean;
}

export class ActiveBillSplitSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  billSplitId!: string;

  @ApiProperty({
    enum: [BillSplitStatus.OPEN, BillSplitStatus.PARTIALLY_PAID],
    enumName: 'BillSplitStatus',
  })
  status!: BillSplitStatus;

  @ApiProperty({ enum: BillSplitMode, enumName: 'BillSplitMode' })
  splitMode!: BillSplitMode;

  @ApiProperty({ enum: ['DINER', 'STAFF'] })
  createdBySource!: string;

  @ApiProperty({ example: 3 })
  participantCount!: number;

  @ApiProperty({ example: 1 })
  paidCount!: number;
}

export class QrBillSummaryResponseDto extends BillSummaryResponseDto {
  @ApiProperty({
    description:
      'true solo si la sucursal tiene ajustes y el split bill está habilitado.',
  })
  splitBillEnabled!: boolean;

  @ApiProperty({ type: ActiveBillSplitSummaryResponseDto, nullable: true })
  activeSplit!: ActiveBillSplitSummaryResponseDto | null;
}

export class DinerBillSplitItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  billItemId!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ example: 1 })
  quantity!: number;

  @ApiProperty({ example: '9000' })
  amount!: string;
}

export class DinerBillSplitParticipantResponseDto {
  @ApiProperty({ format: 'uuid' })
  participantId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Solo en partes pagables (PENDING, PARTIALLY_PAID, FAILED); null en PAID y CANCELLED.',
  })
  participantToken!: string | null;

  @ApiProperty({ type: String, nullable: true })
  displayName!: string | null;

  @ApiProperty({ example: '9000' })
  allocatedAmount!: string;

  @ApiProperty({ example: '0' })
  paidAmount!: string;

  @ApiProperty({
    enum: BillSplitParticipantStatus,
    enumName: 'BillSplitParticipantStatus',
  })
  status!: BillSplitParticipantStatus;

  @ApiProperty({
    type: [DinerBillSplitItemResponseDto],
    description: 'Vacío salvo en divisiones BY_ITEM.',
  })
  items!: DinerBillSplitItemResponseDto[];
}

export class DinerBillSplitResponseDto {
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

  @ApiProperty({ example: '27000' })
  billRemainingAmount!: string;

  @ApiProperty({ type: [DinerBillSplitParticipantResponseDto] })
  participants!: DinerBillSplitParticipantResponseDto[];
}

export class QrBillItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  billItemId!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ example: 2, description: 'Entre 1 y quantity.' })
  availableQuantity!: number;

  @ApiProperty({
    type: [String],
    example: ['9000', '18000'],
    description:
      'Monto CLP de elegir 1, 2, ... availableQuantity unidades de la línea.',
  })
  amountByQuantity!: string[];
}

export class QrBillItemsResponseDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  billId!: string | null;

  @ApiProperty({ example: '27000' })
  billRemainingAmount!: string;

  @ApiProperty({ type: [QrBillItemResponseDto] })
  items!: QrBillItemResponseDto[];
}
