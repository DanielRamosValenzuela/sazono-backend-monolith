import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import { IsDateString, IsOptional } from 'class-validator';
import { ATTENTION_KINDS } from '../../../domain/attention';

export class GetBranchSummaryQueryDto {
  @ApiPropertyOptional({
    example: '2026-07-01',
    description:
      'Inicio del rango (inclusive, YYYY-MM-DD). Si se omite junto con "to", se usan los ultimos 7 dias.',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-07-08',
    description:
      'Fin del rango (inclusive, YYYY-MM-DD). Si se omite junto con "from", se usan los ultimos 7 dias.',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class DailyPaymentsMetricDto {
  @ApiProperty({ example: '2026-07-01' })
  date!: string;

  @ApiProperty({ example: '30000.00' })
  amount!: string;

  @ApiProperty({ example: 6 })
  count!: number;

  @ApiProperty({
    example: '3000.00',
    description:
      'Consumo reembolsado ese dia (por fecha del reembolso). amount ya viene neto.',
  })
  refunded!: string;
}

export class OrdersByStatusMetricDto {
  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  status!: OrderStatus;

  @ApiProperty({ example: 3 })
  count!: number;
}

export class TopItemMetricDto {
  @ApiProperty({ example: 'Pizza Margarita' })
  name!: string;

  @ApiProperty({ example: 24 })
  quantity!: number;

  @ApiProperty({ example: '180000.00' })
  amount!: string;
}

export class BranchSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({
    example: 'America/Santiago',
    description:
      'Zona horaria IANA del restaurante con la que se calculan los dias del resumen.',
  })
  timeZone!: string;

  @ApiProperty({
    example: 4,
    description:
      'Hora local (0 a 23) en que empieza el dia de negocio de la sucursal.',
  })
  businessDayStartHour!: number;

  @ApiProperty({ example: 12 })
  totalTables!: number;

  @ApiProperty({ example: 4 })
  occupiedTables!: number;

  @ApiProperty({ example: 4 })
  openSessions!: number;

  @ApiProperty({
    example: '45000.00',
    description:
      'Ventas netas de hoy: consumo cobrado menos reembolsos de hoy.',
  })
  todayRevenue!: string;

  @ApiProperty({ example: '3000.00' })
  todayRefunded!: string;

  @ApiProperty({ example: 9 })
  todayPaymentsCount!: number;

  @ApiProperty({ example: '5000.00' })
  averageTicket!: string;

  @ApiProperty({
    type: [DailyPaymentsMetricDto],
    description:
      'Serie diaria de pagos. Cubre el rango pedido (from/to) o los ultimos 7 dias por defecto.',
  })
  dailySeries!: DailyPaymentsMetricDto[];

  @ApiProperty({ type: [OrdersByStatusMetricDto] })
  ordersByStatus!: OrdersByStatusMetricDto[];

  @ApiProperty({ type: [TopItemMetricDto] })
  topItems!: TopItemMetricDto[];
}

export class AttentionItemDto {
  @ApiProperty({ enum: ATTENTION_KINDS, example: 'PRINTERS_OFFLINE' })
  kind!: string;

  @ApiProperty({ example: 2 })
  count!: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['Cocina', 'Barra'],
    description:
      'Hasta 3 ejemplos legibles (nombres, etiquetas de ticket o mesa).',
  })
  samples?: string[];
}

export class BranchAttentionResponseDto {
  @ApiProperty({
    type: [AttentionItemDto],
    description:
      'Solo los tipos con al menos un caso pendiente. Lista vacia cuando todo esta en orden.',
  })
  items!: AttentionItemDto[];
}
