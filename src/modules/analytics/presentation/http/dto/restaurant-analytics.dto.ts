import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';
import {
  BRANCH_IDS_MAX_LENGTH,
  BRANCH_IDS_PATTERN,
  CONSOLIDATED_COMPARES,
  CONSOLIDATED_FORMATS,
  CONSOLIDATED_LOCALES,
  CONSOLIDATED_PERIODS,
} from '../../../application/restaurant-analytics';

export class RestaurantStatusQueryDto {
  @ApiPropertyOptional({
    example:
      '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222',
    description:
      'Lista de ids de sucursal separados por coma (máximo 20). Si se omite se usan todas las sucursales activas donde eres administrador.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(BRANCH_IDS_MAX_LENGTH)
  @Matches(BRANCH_IDS_PATTERN)
  branchIds?: string;
}

export class RestaurantSummaryQueryDto extends RestaurantStatusQueryDto {
  @ApiPropertyOptional({
    enum: CONSOLIDATED_PERIODS,
    description:
      'Período relativo al día de negocio de cada sucursal. Excluyente con from/to. Por defecto today.',
  })
  @IsOptional()
  @IsIn(CONSOLIDATED_PERIODS)
  period?: (typeof CONSOLIDATED_PERIODS)[number];

  @ApiPropertyOptional({
    example: '2026-12-01',
    description:
      'Inicio del rango personalizado (YYYY-MM-DD). Debe ir junto con to.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-07',
    description:
      'Fin del rango personalizado (YYYY-MM-DD, inclusive, máximo 92 días).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({
    enum: CONSOLIDATED_COMPARES,
    description:
      'previous: agrega el período inmediatamente anterior de igual duración por sucursal. Se ignora con format=csv.',
  })
  @IsOptional()
  @IsIn(CONSOLIDATED_COMPARES)
  compare?: (typeof CONSOLIDATED_COMPARES)[number];

  @ApiPropertyOptional({
    enum: CONSOLIDATED_FORMATS,
    default: 'json',
    description: 'csv devuelve un archivo con BOM y separador punto y coma.',
  })
  @IsOptional()
  @IsIn(CONSOLIDATED_FORMATS)
  format?: (typeof CONSOLIDATED_FORMATS)[number];

  @ApiPropertyOptional({
    enum: CONSOLIDATED_LOCALES,
    default: 'es',
    description: 'Idioma de los encabezados del CSV. No afecta al JSON.',
  })
  @IsOptional()
  @IsIn(CONSOLIDATED_LOCALES)
  locale?: (typeof CONSOLIDATED_LOCALES)[number];
}
