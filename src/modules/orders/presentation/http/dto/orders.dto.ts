import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  OrderItemStatus,
  OrderSource,
  OrderStatus,
  PaymentPolicy,
  PreparationStationStatus,
  PreparationStationType,
  StationTicketStatus,
} from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateOrderItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  menuItemId!: string;

  @ApiProperty({ example: 2, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(50)
  quantity!: number;

  @ApiPropertyOptional({ example: 'Sin cebolla.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('4', { each: true })
  modifierOptionIds?: string[];
}

export class CreateWaiterOrderDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tableSessionId!: string;

  @ApiProperty({ type: [CreateOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items!: CreateOrderItemDto[];

  @ApiPropertyOptional({ example: 'Ronda dos de la mesa.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CreateQrOrderDto {
  @ApiProperty({ type: [CreateOrderItemDto], maxItems: 30 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items!: CreateOrderItemDto[];

  @ApiPropertyOptional({ example: 'Alergia al mani.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class ListOrdersQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tableSessionId!: string;
}

export class ListBranchReadySummaryQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

export class BranchReadySummaryItemDto {
  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  tableId!: string;

  @ApiProperty()
  tableCode!: string;

  @ApiProperty({ example: false })
  isCounter!: boolean;

  @ApiProperty({ nullable: true, example: 12 })
  ticketNumber!: number | null;

  @ApiProperty({ nullable: true, example: 'Ana' })
  customerLabel!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  openedByStaffUserId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  assignedStaffUserId!: string | null;

  @ApiProperty({ example: 1 })
  readyUndeliveredCount!: number;
}

export class DeliverOrderDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'Tickets de estacion listos que se entregan ahora. Sin esta lista se entrega la orden completa, que debe estar lista en todas sus estaciones.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  stationTicketIds?: string[];
}

export class CancelOrderDto {
  @ApiPropertyOptional({ example: 'Cliente cambio de opinion.' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

class OrderPreparationStationSummaryDto {
  @ApiProperty({ format: 'uuid' })
  preparationStationId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({
    enum: PreparationStationType,
    enumName: 'PreparationStationType',
  })
  stationType!: PreparationStationType;

  @ApiProperty({
    enum: PreparationStationStatus,
    enumName: 'PreparationStationStatus',
  })
  status!: PreparationStationStatus;
}

class OrderItemModifierResponseDto {
  @ApiProperty({ format: 'uuid', nullable: true })
  modifierOptionId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  parentModifierOptionId!: string | null;

  @ApiProperty({ example: 2, description: 'Nivel de anidacion, de 1 a 3.' })
  depth!: number;

  @ApiProperty({ type: [String], example: ['Papas', 'Duquesa'] })
  path!: string[];

  @ApiProperty({ example: 'Duquesa' })
  name!: string;

  @ApiProperty({ example: '1500' })
  priceDelta!: string;
}

class OrderItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  menuItemId!: string | null;

  @ApiProperty({ example: 'Pisco Sour' })
  name!: string;

  @ApiProperty({ example: '5900' })
  unitPrice!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ example: '11800' })
  totalPrice!: string;

  @ApiProperty({ enum: OrderItemStatus, enumName: 'OrderItemStatus' })
  status!: OrderItemStatus;

  @ApiProperty({ nullable: true, required: false })
  notes!: string | null;

  @ApiProperty({ type: OrderPreparationStationSummaryDto })
  preparationStation!: OrderPreparationStationSummaryDto;

  @ApiProperty({ type: [OrderItemModifierResponseDto] })
  modifiers!: OrderItemModifierResponseDto[];
}

class OrderStationTicketSummaryDto {
  @ApiProperty({ format: 'uuid' })
  stationTicketId!: string;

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

  @ApiProperty({ nullable: true, required: false })
  sentAt!: string | null;
}

export class OrderResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ enum: OrderSource, enumName: 'OrderSource' })
  source!: OrderSource;

  @ApiProperty({ enum: PaymentPolicy, enumName: 'PaymentPolicy' })
  paymentPolicy!: PaymentPolicy;

  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  status!: OrderStatus;

  @ApiProperty({ nullable: true, required: false })
  notes!: string | null;

  @ApiProperty({ nullable: true, required: false })
  submittedAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ example: '23600' })
  orderTotalAmount!: string;

  @ApiProperty({ type: [OrderItemResponseDto] })
  items!: OrderItemResponseDto[];

  @ApiProperty({ type: [OrderStationTicketSummaryDto] })
  stationTickets!: OrderStationTicketSummaryDto[];
}

class QrOrderItemModifierResponseDto {
  @ApiProperty({ type: [String], example: ['Papas', 'Duquesa'] })
  path!: string[];

  @ApiProperty({ example: 'Duquesa' })
  name!: string;

  @ApiProperty({ example: '1500' })
  priceDelta!: string;
}

class QrOrderItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty({ example: 'Pisco Sour' })
  name!: string;

  @ApiProperty({ example: '5900' })
  unitPrice!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ example: '11800' })
  totalPrice!: string;

  @ApiProperty({ enum: OrderItemStatus, enumName: 'OrderItemStatus' })
  status!: OrderItemStatus;

  @ApiProperty({ type: [QrOrderItemModifierResponseDto] })
  modifiers!: QrOrderItemModifierResponseDto[];
}

export class QrOrderResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  status!: OrderStatus;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ example: '23600' })
  orderTotalAmount!: string;

  @ApiProperty({ type: [QrOrderItemResponseDto] })
  items!: QrOrderItemResponseDto[];
}
