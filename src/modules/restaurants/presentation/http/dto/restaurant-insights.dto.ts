import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { AttentionItemDto } from '../../../../analytics/presentation/http/dto/analytics.dto';

export const RESTAURANT_ACTIVITY_DEFAULT_LIMIT = 10;
export const RESTAURANT_ACTIVITY_MAX_LIMIT = 50;
export const RESTAURANT_FEE_SUMMARY_PERIODS = 6;

export class RestaurantAttentionBranchDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: 'Centro' })
  name!: string;

  @ApiProperty({
    type: [AttentionItemDto],
    description:
      'Solo los tipos con al menos un caso pendiente. Lista vacia cuando todo esta en orden. PAYMENT_ACCOUNT_ERROR es del restaurante y se repite en cada sucursal.',
  })
  items!: AttentionItemDto[];
}

export class RestaurantAttentionResponseDto {
  @ApiProperty({
    type: [RestaurantAttentionBranchDto],
    description: 'Una entrada por sucursal activa.',
  })
  branches!: RestaurantAttentionBranchDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-09T01:30:00.000Z',
    description:
      'Ultimo pedido (sin borradores) de las sucursales activas, o null.',
  })
  lastOrderAt!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-08T21:15:00.000Z',
    description: 'Ultimo pago PAID de las sucursales activas, o null.',
  })
  lastPaidAt!: string | null;
}

export class ListRestaurantActivityQueryDto {
  @ApiPropertyOptional({
    default: RESTAURANT_ACTIVITY_DEFAULT_LIMIT,
    minimum: 1,
    maximum: RESTAURANT_ACTIVITY_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(RESTAURANT_ACTIVITY_MAX_LIMIT)
  limit?: number;
}

export class RestaurantActivityChangeDto {
  @ApiProperty({ example: 'status' })
  field!: string;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'number' }],
    nullable: true,
    example: 'ACTIVE',
  })
  before!: string | number | null;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'number' }],
    nullable: true,
    example: 'INACTIVE',
  })
  after!: string | number | null;
}

export class RestaurantActivityItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: '2026-12-08T15:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Camila',
    description:
      'Nombre de pila de quien hizo el cambio; null si ya no existe. Nunca el apellido ni el id.',
  })
  operatorFirstName!: string | null;

  @ApiProperty({ type: [RestaurantActivityChangeDto] })
  changes!: RestaurantActivityChangeDto[];
}

export class RestaurantActivityResponseDto {
  @ApiProperty({ type: [RestaurantActivityItemDto] })
  items!: RestaurantActivityItemDto[];
}

export class RestaurantFeeSummaryItemDto {
  @ApiProperty({ example: '2026-11' })
  period!: string;

  @ApiProperty({ example: '1011624.00' })
  netSales!: string;

  @ApiProperty({ example: '0.00' })
  carryOver!: string;

  @ApiProperty({ example: 100 })
  feeBps!: number;

  @ApiProperty({ example: '10116.00' })
  feeAmount!: string;

  @ApiProperty({ enum: ['ISSUED', 'PAID', 'WAIVED', 'VOID'] })
  status!: string;
}

export class RestaurantFeeSummaryResponseDto {
  @ApiProperty({
    type: [RestaurantFeeSummaryItemDto],
    description: `Los ultimos ${RESTAURANT_FEE_SUMMARY_PERIODS} periodos emitidos, el mas reciente primero. Sin borradores.`,
  })
  items!: RestaurantFeeSummaryItemDto[];
}
