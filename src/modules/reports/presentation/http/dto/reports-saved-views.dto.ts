import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import {
  MAX_SAVED_VIEWS,
  MAX_SAVED_VIEW_NAME,
  SAVED_VIEW_SORT_FIELDS,
  SAVED_VIEW_TABS,
  normalizeSavedViewFilters,
} from '../../../application/saved-view-filters';
import { SORT_DIRECTIONS } from '../../../application/report-types';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

@ValidatorConstraint({ name: 'isSavedViewFilters', async: false })
export class SavedViewFiltersConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return normalizeSavedViewFilters(value) !== null;
  }

  defaultMessage(): string {
    return 'filters contiene una clave o un valor no permitido';
  }
}

export class SavedViewSortDto {
  @ApiProperty({ enum: SAVED_VIEW_SORT_FIELDS })
  @IsIn(SAVED_VIEW_SORT_FIELDS)
  field!: (typeof SAVED_VIEW_SORT_FIELDS)[number];

  @ApiProperty({ enum: SORT_DIRECTIONS })
  @IsIn(SORT_DIRECTIONS)
  direction!: (typeof SORT_DIRECTIONS)[number];
}

export class SavedViewBodyDto {
  @ApiProperty({
    minLength: 1,
    maxLength: MAX_SAVED_VIEW_NAME,
    description:
      'Nombre de la vista. Guardar otro con el mismo nombre (sin distinguir mayúsculas) lo reemplaza.',
  })
  @Transform(trim)
  @IsString()
  @Length(1, MAX_SAVED_VIEW_NAME)
  @Matches(/^\P{Cc}*$/u)
  name!: string;

  @ApiPropertyOptional({
    enum: SAVED_VIEW_TABS,
    nullable: true,
    description: 'Pestaña de reportes a la que pertenece la vista.',
  })
  @IsOptional()
  @IsIn(SAVED_VIEW_TABS)
  tab?: (typeof SAVED_VIEW_TABS)[number] | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Filtros guardados (sin fechas). Solo claves conocidas: cashierId, waiterId, tableId, zoneId, method, source, status, weekdays, timeFrom, timeTo, minTotal, maxTotal, minTip, hasTip, q, productName, categoryPath.',
  })
  @IsObject()
  @Validate(SavedViewFiltersConstraint)
  filters!: Record<string, string>;

  @ApiPropertyOptional({ type: SavedViewSortDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SavedViewSortDto)
  sort?: SavedViewSortDto;
}

export class ImportSavedViewsDto {
  @ApiProperty({
    type: [SavedViewBodyDto],
    minItems: 1,
    maxItems: MAX_SAVED_VIEWS,
    description: 'Vistas locales a importar, las más recientes primero.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SAVED_VIEWS)
  @ValidateNested({ each: true })
  @Type(() => SavedViewBodyDto)
  views!: SavedViewBodyDto[];
}
