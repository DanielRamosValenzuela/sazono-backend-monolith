import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { MAX_MENU_NAME } from '../../../domain/menu-transfer';
import { MenuListItemResponseDto } from './menus.dto';

export const EXPORT_FORMATS = ['json', 'csv'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ExportMenuQueryDto {
  @ApiPropertyOptional({
    enum: EXPORT_FORMATS,
    default: 'json',
    description:
      'json: carta completa. csv: una fila por producto para editar precios en una planilla.',
  })
  @IsOptional()
  @IsIn(EXPORT_FORMATS)
  format?: ExportFormat;
}

export class ImportMenuDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Sucursal donde se crea la carta en borrador.',
  })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({
    example: 'Carta invierno 2026 (importada)',
    description:
      'Nombre de la carta nueva. Sin él se usa el nombre del archivo más " (importada)".',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MENU_NAME)
  name?: string;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    default: 'false',
    description:
      'Crear en la sucursal las estaciones del archivo que no existen. Las estaciones no se pueden borrar después, solo desactivar.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  createMissingStations?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Estación ACTIVA de la sucursal que se usa para los productos sin estación o con una estación que no existe.',
  })
  @IsOptional()
  @IsUUID()
  defaultStationId?: string;
}

export class CopyMenuToBranchDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Sucursal de destino, distinta de la de la carta y del mismo restaurante.',
  })
  @IsUUID()
  targetBranchId!: string;

  @ApiPropertyOptional({
    example: 'Carta invierno 2026 (copia)',
    description:
      'Nombre de la carta nueva. Sin él se usa el nombre de la carta más " (copia)".',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MENU_NAME)
  name?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Crear en el destino las estaciones que no existen (se emparejan por nombre).',
  })
  @IsOptional()
  @Transform(
    ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
  )
  @IsBoolean()
  createMissingStations?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Estación ACTIVA del destino para los productos cuya estación no existe allí.',
  })
  @IsOptional()
  @IsUUID()
  defaultStationId?: string;
}

export class ImportIssueDto {
  @ApiProperty({
    example: 'PRICE_INVALID',
    description:
      'Código estable de la incidencia. Los errores bloquean la importación y las advertencias no.',
  })
  code!: string;

  @ApiProperty({ description: 'Mensaje en español con tildes.' })
  message!: string;

  @ApiPropertyOptional({
    example: 'categories[1].items[3].price',
    description: 'Ruta dentro del archivo JSON.',
  })
  path?: string;

  @ApiPropertyOptional({
    description:
      'Número de registro del CSV, empezando en 1 con la cabecera y contando los registros vacíos omitidos.',
  })
  row?: number;

  @ApiPropertyOptional({
    example: 'precio',
    description: 'Columna del CSV (nombre normalizado de la cabecera).',
  })
  column?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }] },
    description: 'Valores para armar el mensaje en otro idioma.',
  })
  params?: Record<string, string | number>;
}

export class ImportStationSummaryDto {
  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ['MATCHED', 'CREATE', 'FALLBACK', 'MISSING'] })
  resolution!: string;

  @ApiProperty({ type: String, nullable: true })
  targetStationId!: string | null;

  @ApiProperty()
  itemCount!: number;
}

export class ImportSummaryDto {
  @ApiProperty()
  categories!: number;

  @ApiProperty()
  items!: number;

  @ApiProperty()
  modifierGroupsCreated!: number;

  @ApiProperty()
  modifierGroupsReused!: number;

  @ApiProperty()
  optionsCreated!: number;

  @ApiProperty()
  translations!: number;

  @ApiProperty()
  imagesKept!: number;

  @ApiProperty()
  imagesDropped!: number;

  @ApiProperty({
    description: 'Productos del archivo que no traen estación.',
  })
  itemsWithoutStation!: number;

  @ApiProperty({ type: [ImportStationSummaryDto] })
  stations!: ImportStationSummaryDto[];
}

export class ImportReportDto {
  @ApiProperty({ description: 'false si hay al menos un error.' })
  valid!: boolean;

  @ApiProperty({ enum: ['json', 'csv'] })
  format!: string;

  @ApiProperty({ description: 'Nombre que tendrá la carta nueva.' })
  menuName!: string;

  @ApiProperty({ type: ImportSummaryDto })
  summary!: ImportSummaryDto;

  @ApiProperty({
    type: [ImportIssueDto],
    description: 'Hasta 200 errores; totalErrors trae el total real.',
  })
  errors!: ImportIssueDto[];

  @ApiProperty({
    type: [ImportIssueDto],
    description: 'Hasta 200 advertencias; totalWarnings trae el total real.',
  })
  warnings!: ImportIssueDto[];

  @ApiProperty()
  totalErrors!: number;

  @ApiProperty()
  totalWarnings!: number;

  @ApiProperty({ description: 'true si errors o warnings se recortaron.' })
  truncated!: boolean;
}

export class ImportMenuResponseDto extends ImportReportDto {
  @ApiProperty({
    type: MenuListItemResponseDto,
    description: 'La carta nueva, siempre en estado DRAFT.',
  })
  menu!: MenuListItemResponseDto;
}
