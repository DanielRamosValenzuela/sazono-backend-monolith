import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  OrderItemStatus,
  OrderSource,
  PaymentPolicy,
  StationTicketStatus,
  PreparationStationType,
} from '@prisma/client';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEnum, IsOptional, IsUUID, Length } from 'class-validator';
import { ALLERGEN_TAGS } from '../../../../menus/domain/dietary-tags';

export class ListStationTicketsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  preparationStationId?: string;

  @ApiPropertyOptional({
    enum: StationTicketStatus,
    enumName: 'StationTicketStatus',
  })
  @IsOptional()
  @IsEnum(StationTicketStatus)
  status?: StationTicketStatus;
}

export class UpdateStationTicketStatusDto {
  @ApiProperty({
    enum: StationTicketStatus,
    enumName: 'StationTicketStatus',
  })
  @IsEnum(StationTicketStatus)
  status!: StationTicketStatus;
}

export class ReportStationTicketDto {
  @ApiProperty({
    example: 'Pedido duplicado, la mesa ya estaba cerrada.',
    minLength: 3,
    maxLength: 250,
  })
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Length(3, 250, {
    message: 'El motivo es obligatorio (entre 3 y 250 caracteres).',
  })
  reason!: string;
}

export class ReportStationTicketResponseDto {
  @ApiProperty({ example: true })
  reported!: boolean;
}

class StationTicketItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  stationTicketItemId!: string;

  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty({ example: 'Pisco Sour' })
  name!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ enum: OrderItemStatus, enumName: 'OrderItemStatus' })
  status!: OrderItemStatus;

  @ApiProperty({ nullable: true, required: false })
  notes!: string | null;

  @ApiProperty({ type: [String], example: ['Huevo frito', 'Palta'] })
  modifiers!: string[];

  @ApiProperty({ enum: ALLERGEN_TAGS, isArray: true, example: ['GLUTEN'] })
  allergens!: string[];
}

export type StationTicketPrintStatus =
  'NONE' | 'PENDING' | 'PRINTED' | 'FAILED';

export class StationTicketPrintDto {
  @ApiProperty({ enum: ['NONE', 'PENDING', 'PRINTED', 'FAILED'] })
  status!: StationTicketPrintStatus;

  @ApiProperty({ format: 'uuid', nullable: true })
  lastJobId!: string | null;

  @ApiProperty({ example: false })
  printerOffline!: boolean;
}

export class StationTicketResponseDto {
  @ApiProperty({ format: 'uuid' })
  stationTicketId!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  preparationStationId!: string;

  @ApiProperty()
  stationName!: string;

  @ApiProperty({
    enum: PreparationStationType,
    enumName: 'PreparationStationType',
  })
  stationType!: PreparationStationType;

  @ApiProperty({ enum: StationTicketStatus, enumName: 'StationTicketStatus' })
  status!: StationTicketStatus;

  @ApiProperty({ nullable: true, example: '#01-023' })
  displayNumber!: string | null;

  @ApiProperty({ enum: OrderSource, enumName: 'OrderSource' })
  orderSource!: OrderSource;

  @ApiProperty({ enum: PaymentPolicy, enumName: 'PaymentPolicy' })
  paymentPolicy!: PaymentPolicy;

  @ApiProperty({
    example: false,
    description:
      'Verdadero cuando el ticket cancelado pertenece a una orden prepagada: la cuenta sigue cobrada y el reembolso se hace desde Caja.',
  })
  refundRequired!: boolean;

  @ApiProperty({ example: 'M01' })
  tableCode!: string;

  @ApiProperty({ example: false })
  isCounter!: boolean;

  @ApiProperty({ nullable: true, example: 12 })
  ticketNumber!: number | null;

  @ApiProperty({ nullable: true, example: 'Ana' })
  customerLabel!: string | null;

  @ApiProperty({ nullable: true, required: false })
  orderNotes!: string | null;

  @ApiProperty({
    example: false,
    description:
      'Verdadero cuando las notas del pedido o de algún plato de este ticket mencionan alergia, celiaquía, intolerancia, gluten o lactosa.',
  })
  allergyAlert!: boolean;

  @ApiProperty({ nullable: true, required: false })
  sentAt!: string | null;

  @ApiProperty({ nullable: true, required: false })
  startedAt!: string | null;

  @ApiProperty({ nullable: true, required: false })
  completedAt!: string | null;

  @ApiProperty({ type: StationTicketPrintDto })
  print!: StationTicketPrintDto;

  @ApiProperty({ type: [StationTicketItemResponseDto] })
  items!: StationTicketItemResponseDto[];
}
