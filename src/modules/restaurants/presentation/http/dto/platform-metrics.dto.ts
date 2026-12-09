import { ApiProperty } from '@nestjs/swagger';

export class PlatformMetricsTotalsDto {
  @ApiProperty({ example: 10 })
  restaurants!: number;

  @ApiProperty({ example: 9 })
  activeRestaurants!: number;

  @ApiProperty({ example: 14 })
  branches!: number;

  @ApiProperty({ example: 80 })
  staffUsers!: number;

  @ApiProperty({
    example: '1250000.00',
    description:
      'Ventas netas procesadas: pagos PAID sin propinas menos reembolsos exitosos, todo el historial.',
  })
  paymentsAmount!: string;

  @ApiProperty({ example: 342 })
  paymentsCount!: number;

  @ApiProperty({
    example: '2026-11',
    description: 'Ultimo mes cerrado (America/Santiago).',
  })
  lastClosedMonthPeriod!: string;

  @ApiProperty({
    example: '10116.00',
    required: false,
    description:
      'Comision de Sazono del ultimo mes cerrado: estados en borrador, emitidos o pagados (excluye exonerados y anulados). Solo para propietarios de plataforma: se omite para soporte.',
  })
  lastClosedMonthFee?: string;

  @ApiProperty({
    example: 2,
    required: false,
    description:
      'Estados de cuenta emitidos y aun no pagados. Solo para propietarios de plataforma: se omite para soporte.',
  })
  pendingStatementsCount?: number;

  @ApiProperty({ example: 3, description: 'Leads con estado NEW.' })
  newLeadsCount!: number;
}

export class MonthlyPaymentsMetricDto {
  @ApiProperty({ example: '2026-01' })
  month!: string;

  @ApiProperty({
    example: '150000.00',
    description: 'Ventas netas del mes (sin propinas, menos reembolsos).',
  })
  amount!: string;

  @ApiProperty({ example: 40 })
  count!: number;
}

export class TopRestaurantMetricDto {
  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty({ example: 'Sazono Bistro' })
  name!: string;

  @ApiProperty({ example: '500000.00' })
  amount!: string;

  @ApiProperty({ example: 120 })
  count!: number;
}

export class PlatformMetricsResponseDto {
  @ApiProperty({ type: PlatformMetricsTotalsDto })
  totals!: PlatformMetricsTotalsDto;

  @ApiProperty({ type: [MonthlyPaymentsMetricDto] })
  monthlyPayments!: MonthlyPaymentsMetricDto[];

  @ApiProperty({ type: [TopRestaurantMetricDto] })
  topRestaurants!: TopRestaurantMetricDto[];
}
