import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  MenuCategoryStatus,
  MenuItemType,
  MenuStatus,
  ModifierSelectionType,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DIETARY_TAGS, type DietaryTag } from '../../../domain/dietary-tags';

const PRICE_PATTERN = /^[0-9]{1,9}$/;
const PRICE_DELTA_PATTERN = /^-?[0-9]{1,9}$/;
const PRICE_MESSAGE =
  'El precio debe ser un número entero en pesos (CLP), sin decimales ni signo, de hasta 9 dígitos.';
const PRICE_DELTA_MESSAGE =
  'El costo adicional debe ser un número entero en pesos (CLP), sin decimales, de hasta 9 dígitos.';
const NAME_EMPTY_MESSAGE = 'El nombre no puede estar vacío.';
const MAX_SORT_ORDER = 100_000;
const MAX_SELECT = 50;

function trimString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function DietaryTagsInput(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      enum: DIETARY_TAGS,
      isArray: true,
      maxItems: DIETARY_TAGS.length,
      description:
        'Etiquetas dietarias del item. Un arreglo vacio las borra. Sin el campo no cambian.',
    }),
    IsOptional(),
    IsArray(),
    ArrayMaxSize(DIETARY_TAGS.length),
    ArrayUnique(),
    IsIn(DIETARY_TAGS, { each: true }),
  );
}

function TrimmedName(maxLength: number): PropertyDecorator {
  return applyDecorators(
    Transform(trimString),
    IsString(),
    IsNotEmpty({ message: NAME_EMPTY_MESSAGE }),
    MaxLength(maxLength),
  );
}

export class ModifierOptionResponseDto {
  @ApiProperty({ format: 'uuid' })
  modifierOptionId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '1500' })
  priceDelta!: string;

  @ApiProperty()
  isAvailable!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: String, nullable: true })
  imageUrl!: string | null;

  @ApiProperty({
    type: () => [ModifierGroupResponseDto],
    description:
      'Sub-grupos que se abren al elegir esta opcion. Vacio si no tiene.',
  })
  childGroups!: ModifierGroupResponseDto[];

  @ApiProperty({
    type: () => [TranslationResponseDto],
    required: false,
    description:
      'Traducciones del nombre. Solo se envia al listar grupos y en la carta publicada para el personal.',
  })
  translations?: TranslationResponseDto[];
}

export class ModifierGroupResponseDto {
  @ApiProperty({ format: 'uuid' })
  modifierGroupId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'Opcion que abre este grupo. Null en grupos raiz.',
  })
  parentOptionId!: string | null;

  @ApiProperty({ example: 1, description: 'Nivel del grupo, de 1 a 3.' })
  depth!: number;

  @ApiProperty()
  name!: string;

  @ApiProperty({
    enum: ModifierSelectionType,
    enumName: 'ModifierSelectionType',
  })
  selectionType!: ModifierSelectionType;

  @ApiProperty()
  minSelect!: number;

  @ApiProperty({ nullable: true, required: false })
  maxSelect!: number | null;

  @ApiProperty()
  isRequired!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: [ModifierOptionResponseDto] })
  options!: ModifierOptionResponseDto[];

  @ApiProperty({
    type: () => [TranslationResponseDto],
    required: false,
    description:
      'Traducciones del nombre. Solo se envia al listar grupos y en la carta publicada para el personal.',
  })
  translations?: TranslationResponseDto[];
}

export class CreateModifierGroupDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Opcion padre. Crea un sub-grupo (maximo 3 niveles). No se puede cambiar despues.',
  })
  @IsOptional()
  @IsUUID()
  parentOptionId?: string;

  @ApiProperty({ example: 'Elige tu acompañamiento' })
  @TrimmedName(120)
  name!: string;

  @ApiProperty({
    enum: ModifierSelectionType,
    enumName: 'ModifierSelectionType',
  })
  @IsEnum(ModifierSelectionType)
  selectionType!: ModifierSelectionType;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SELECT)
  minSelect?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SELECT)
  maxSelect?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class UpdateModifierGroupDto {
  @ApiPropertyOptional({ example: 'Elige tu acompañamiento' })
  @IsOptional()
  @TrimmedName(120)
  name?: string;

  @ApiPropertyOptional({
    enum: ModifierSelectionType,
    enumName: 'ModifierSelectionType',
  })
  @IsOptional()
  @IsEnum(ModifierSelectionType)
  selectionType?: ModifierSelectionType;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SELECT)
  minSelect?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SELECT)
  maxSelect?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class CreateModifierOptionDto {
  @ApiProperty({ example: 'Papas fritas' })
  @TrimmedName(120)
  name!: string;

  @ApiPropertyOptional({ example: '0' })
  @IsOptional()
  @Matches(PRICE_DELTA_PATTERN, { message: PRICE_DELTA_MESSAGE })
  priceDelta?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class UpdateModifierOptionDto {
  @ApiPropertyOptional({ example: 'Papas fritas' })
  @IsOptional()
  @TrimmedName(120)
  name?: string;

  @ApiPropertyOptional({ example: '0' })
  @IsOptional()
  @Matches(PRICE_DELTA_PATTERN, { message: PRICE_DELTA_MESSAGE })
  priceDelta?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class SetMenuItemModifierGroupsDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  modifierGroupIds!: string[];
}

export class ListModifierGroupsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

class PreparationStationSummaryResponseDto {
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

export class TranslationResponseDto {
  @ApiProperty({ example: 'en' })
  locale!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  description!: string | null;
}

class MenuItemSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuItemId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  description!: string | null;

  @ApiProperty({ example: '11900' })
  price!: string;

  @ApiProperty({ nullable: true, required: false })
  sku!: string | null;

  @ApiProperty({ enum: MenuItemType, enumName: 'MenuItemType' })
  itemType!: MenuItemType;

  @ApiProperty()
  isAvailable!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ nullable: true, required: false })
  imageUrl!: string | null;

  @ApiProperty({ enum: DIETARY_TAGS, isArray: true })
  dietaryTags!: string[];

  @ApiProperty({ type: [TranslationResponseDto] })
  translations!: TranslationResponseDto[];

  @ApiProperty({ type: PreparationStationSummaryResponseDto })
  preparationStation!: PreparationStationSummaryResponseDto;

  @ApiProperty({ type: [ModifierGroupResponseDto] })
  modifierGroups!: ModifierGroupResponseDto[];
}

export class MenuCategoryResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty({ format: 'uuid' })
  menuId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({
    enum: MenuCategoryStatus,
    enumName: 'MenuCategoryStatus',
  })
  status!: MenuCategoryStatus;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Categoria padre (null = categoria raiz).',
  })
  parentId!: string | null;
}

export class CategoryAvailabilityDto {
  @ApiProperty({
    type: [Number],
    nullable: true,
    description:
      'Dias de la semana (1 = lunes a 7 = domingo) en que la categoria esta disponible. null = todos los dias.',
  })
  days!: number[] | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '07:00',
    description: 'Hora de inicio HH:mm (24 h). null = todo el dia.',
  })
  from!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '12:00',
    description:
      'Hora de termino HH:mm (24 h). Si es menor o igual que from, termina al dia siguiente (00:00 = fin del dia). null = todo el dia.',
  })
  until!: string | null;
}

export class ScheduleHiddenCategoryDto {
  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Proxima vez que la categoria vuelve a estar vigente (ISO UTC).',
  })
  nextAvailableAt!: string | null;
}

class MenuCategoryDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Categoria padre (null = categoria raiz). La lista de categorias sigue siendo plana.',
  })
  parentId!: string | null;

  @ApiProperty({
    enum: MenuCategoryStatus,
    enumName: 'MenuCategoryStatus',
  })
  status!: MenuCategoryStatus;

  @ApiProperty({ type: [TranslationResponseDto] })
  translations!: TranslationResponseDto[];

  @ApiProperty({
    type: CategoryAvailabilityDto,
    nullable: true,
    required: false,
    description:
      'Ventana horaria de la categoria (null = siempre disponible). La clave siempre viaja; ausente solo con un backend antiguo.',
  })
  availability!: CategoryAvailabilityDto | null;

  @ApiProperty({ type: [MenuItemSummaryResponseDto] })
  items!: MenuItemSummaryResponseDto[];
}

export class PreparationStationResponseDto {
  @ApiProperty({ format: 'uuid' })
  preparationStationId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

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

export class MenuItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuItemId!: string;

  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  description!: string | null;

  @ApiProperty({ example: '5900' })
  price!: string;

  @ApiProperty({ nullable: true, required: false })
  sku!: string | null;

  @ApiProperty({ enum: MenuItemType, enumName: 'MenuItemType' })
  itemType!: MenuItemType;

  @ApiProperty()
  isAvailable!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ nullable: true, required: false })
  imageUrl!: string | null;

  @ApiProperty({ enum: DIETARY_TAGS, isArray: true })
  dietaryTags!: string[];

  @ApiProperty({ type: PreparationStationSummaryResponseDto })
  preparationStation!: PreparationStationSummaryResponseDto;

  @ApiProperty({ type: [ModifierGroupResponseDto] })
  modifierGroups!: ModifierGroupResponseDto[];
}

export class MenuListItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: MenuStatus, enumName: 'MenuStatus' })
  status!: MenuStatus;

  @ApiProperty()
  version!: number;

  @ApiProperty()
  defaultLanguage!: string;

  @ApiProperty({ nullable: true, required: false })
  publishedAt!: string | null;

  @ApiProperty()
  isDefaultMenu!: boolean;

  @ApiProperty()
  categoryCount!: number;

  @ApiProperty()
  itemCount!: number;
}

export class MenuDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: MenuStatus, enumName: 'MenuStatus' })
  status!: MenuStatus;

  @ApiProperty()
  version!: number;

  @ApiProperty()
  defaultLanguage!: string;

  @ApiProperty({ nullable: true, required: false })
  publishedAt!: string | null;

  @ApiProperty()
  isDefaultMenu!: boolean;

  @ApiProperty({ type: [MenuCategoryDetailResponseDto] })
  categories!: MenuCategoryDetailResponseDto[];
}

export class StaffPublishedMenuResponseDto extends MenuDetailResponseDto {
  @ApiProperty({
    type: [ScheduleHiddenCategoryDto],
    description:
      'Categorias de nivel superior ocultas ahora por su ventana horaria (maximo 10), con el nombre original de la carta.',
  })
  scheduleHidden!: ScheduleHiddenCategoryDto[];

  @ApiProperty({ example: 'America/Santiago' })
  timeZone!: string;

  @ApiProperty({
    description:
      'true si alguna categoria activa de la carta tiene ventana horaria.',
  })
  hasSchedule!: boolean;
}

export class MenuPublishWarningDto {
  @ApiProperty({ example: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE' })
  code!: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE';

  @ApiProperty()
  optionName!: string;

  @ApiProperty()
  groupName!: string;
}

export class MenuPublishIssueDto {
  @ApiProperty({ example: 'NO_ORDERABLE_ITEMS' })
  code!: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional()
  itemName?: string;

  @ApiPropertyOptional()
  groupName?: string;

  @ApiPropertyOptional()
  optionName?: string;
}

export class MenuPublishCheckResponseDto {
  @ApiProperty({ type: [MenuPublishIssueDto] })
  errors!: MenuPublishIssueDto[];

  @ApiProperty({ type: [MenuPublishIssueDto] })
  warnings!: MenuPublishIssueDto[];
}

export class PublishMenuResponseDto extends MenuDetailResponseDto {
  @ApiProperty({ type: [MenuPublishWarningDto] })
  warnings!: MenuPublishWarningDto[];
}

export class QrModifierOptionDto {
  @ApiProperty({ format: 'uuid' })
  modifierOptionId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '1500' })
  priceDelta!: string;

  @ApiProperty()
  isAvailable!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: String, nullable: true })
  imageUrl!: string | null;

  @ApiProperty({ type: () => [QrModifierGroupDto] })
  childGroups!: QrModifierGroupDto[];
}

export class QrModifierGroupDto {
  @ApiProperty({ format: 'uuid' })
  modifierGroupId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({
    enum: ModifierSelectionType,
    enumName: 'ModifierSelectionType',
  })
  selectionType!: ModifierSelectionType;

  @ApiProperty()
  minSelect!: number;

  @ApiProperty({ type: Number, nullable: true })
  maxSelect!: number | null;

  @ApiProperty()
  isRequired!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: [QrModifierOptionDto] })
  options!: QrModifierOptionDto[];
}

export class QrMenuItemDto {
  @ApiProperty({ format: 'uuid' })
  menuItemId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ example: '5900' })
  price!: string;

  @ApiProperty({ enum: MenuItemType, enumName: 'MenuItemType' })
  itemType!: MenuItemType;

  @ApiProperty()
  isAvailable!: boolean;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: String, nullable: true })
  imageUrl!: string | null;

  @ApiProperty({ enum: DIETARY_TAGS, isArray: true })
  dietaryTags!: string[];

  @ApiProperty({ type: [QrModifierGroupDto] })
  modifierGroups!: QrModifierGroupDto[];
}

export class QrMenuCategoryDto {
  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ enum: MenuCategoryStatus, enumName: 'MenuCategoryStatus' })
  status!: MenuCategoryStatus;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  parentId!: string | null;

  @ApiProperty({
    type: CategoryAvailabilityDto,
    nullable: true,
    required: false,
    description:
      'Ventana horaria de la categoria (null = siempre disponible). La clave siempre viaja; ausente solo con un backend antiguo.',
  })
  availability!: CategoryAvailabilityDto | null;

  @ApiProperty({ type: [QrMenuItemDto] })
  items!: QrMenuItemDto[];
}

export class QrMenuTableDto {
  @ApiProperty({ example: 'M01' })
  code!: string;

  @ApiProperty({ example: 'Mesa 1' })
  name!: string;
}

export class QrMenuResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  defaultLanguage!: string;

  @ApiProperty()
  qrOrderingEnabled!: boolean;

  @ApiProperty({
    enum: ['MANUAL', 'OUTSIDE_HOURS'],
    nullable: true,
    required: false,
    description:
      'Motivo por el que no se reciben pedidos por QR (interruptor manual o fuera del horario de atencion). null cuando estan abiertos.',
  })
  orderingClosedReason?: 'MANUAL' | 'OUTSIDE_HOURS' | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    required: false,
    description:
      'Proxima apertura (ISO UTC) cuando el motivo es OUTSIDE_HOURS.',
  })
  nextOpenAt?: string | null;

  @ApiProperty({
    required: false,
    example: 'America/Santiago',
    description: 'Zona horaria IANA de la sucursal.',
  })
  timeZone?: string;

  @ApiProperty({
    required: false,
    description:
      'true si la sucursal tiene horario de atencion o alguna categoria tiene ventana horaria (el cliente refresca la carta con mayor frecuencia).',
  })
  hasSchedule?: boolean;

  @ApiProperty({
    type: [ScheduleHiddenCategoryDto],
    required: false,
    description:
      'Categorias de nivel superior ocultas ahora por su ventana horaria (maximo 10). Vacio cuando la sucursal esta cerrada.',
  })
  hiddenCategories?: ScheduleHiddenCategoryDto[];

  @ApiProperty({ type: [QrMenuCategoryDto] })
  categories!: QrMenuCategoryDto[];

  @ApiProperty({ type: QrMenuTableDto })
  table!: QrMenuTableDto;

  @ApiProperty({ example: 'Sazono Bistro' })
  restaurantName!: string;

  @ApiProperty({ example: 'Providencia' })
  branchName!: string;
}

export class CreatePreparationStationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ example: 'Cocina caliente' })
  @TrimmedName(80)
  name!: string;

  @ApiProperty({
    enum: PreparationStationType,
    enumName: 'PreparationStationType',
  })
  @IsEnum(PreparationStationType)
  stationType!: PreparationStationType;
}

export class ListPreparationStationsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

export class UpdatePreparationStationDto {
  @ApiPropertyOptional({ example: 'Cocina caliente' })
  @IsOptional()
  @TrimmedName(80)
  name?: string;

  @ApiPropertyOptional({
    enum: PreparationStationType,
    enumName: 'PreparationStationType',
  })
  @IsOptional()
  @IsEnum(PreparationStationType)
  stationType?: PreparationStationType;

  @ApiPropertyOptional({
    enum: PreparationStationStatus,
    enumName: 'PreparationStationStatus',
  })
  @IsOptional()
  @IsEnum(PreparationStationStatus)
  status?: PreparationStationStatus;

  @ApiPropertyOptional({
    description:
      'true confirma desactivar una estacion que usan items de la carta publicada (si no, responde 409 STATION_IN_USE).',
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

export class CreateMenuDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ example: 'Carta invierno 2026' })
  @TrimmedName(120)
  name!: string;

  @ApiProperty({ example: 'es' })
  @IsIn(['es', 'en'])
  defaultLanguage!: string;
}

export class DuplicateMenuDto {
  @ApiPropertyOptional({ example: 'Carta invierno 2026 (copia)' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;
}

export class UpdateMenuDto {
  @ApiProperty({ example: 'Carta invierno 2026' })
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;
}

export class ListMenusQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

export class DeleteMenuCategoryQueryDto {
  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description:
      'true elimina tambien los productos de la categoria. Sin esto, una categoria con productos responde 409 CATEGORY_HAS_ITEMS.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  cascade?: 'true' | 'false';
}

export class DeleteModifierGroupQueryDto {
  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description:
      'true quita el grupo de los productos de cartas en borrador o archivadas antes de eliminarlo. Una carta publicada siempre bloquea (409 MODIFIER_GROUP_IN_USE).',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  detach?: 'true' | 'false';
}

export class CreateMenuCategoryDto {
  @ApiProperty({ example: 'Fondos' })
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Categoria padre de la misma carta. Maximo 3 niveles. Omitir para crear una categoria raiz.',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class CreateMenuItemDto {
  @ApiProperty({ example: 'Pisco Sour' })
  @TrimmedName(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Pisco, limon, goma y clara.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ example: '5900' })
  @Matches(PRICE_PATTERN, { message: PRICE_MESSAGE })
  price!: string;

  @ApiPropertyOptional({ example: 'TRG-001' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sku?: string;

  @ApiProperty({ enum: MenuItemType, enumName: 'MenuItemType' })
  @IsEnum(MenuItemType)
  itemType!: MenuItemType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  preparationStationId!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @DietaryTagsInput()
  dietaryTags?: DietaryTag[];

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class UpdateMenuCategoryDto {
  @ApiPropertyOptional({ example: 'Fondos' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;

  @ApiPropertyOptional({
    enum: MenuCategoryStatus,
    enumName: 'MenuCategoryStatus',
  })
  @IsOptional()
  @IsEnum(MenuCategoryStatus)
  status?: MenuCategoryStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description:
      'Nueva categoria padre de la misma carta (maximo 3 niveles, sin ciclos). null la mueve a la raiz; omitir no la cambia.',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string | null;
}

export class UpdateMenuItemDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Mueve el item a otra categoria de la misma carta draft. Sin sortOrder queda al final de la categoria destino.',
  })
  @IsOptional()
  @IsUUID()
  menuCategoryId?: string;

  @ApiPropertyOptional({ example: 'Pisco Sour' })
  @IsOptional()
  @TrimmedName(120)
  name?: string;

  @ApiPropertyOptional({
    example: 'Pisco, limon, goma y clara.',
    type: String,
    nullable: true,
    description: 'Cadena vacia o null borra la descripcion.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ example: '5900' })
  @IsOptional()
  @Matches(PRICE_PATTERN, { message: PRICE_MESSAGE })
  price?: string;

  @ApiPropertyOptional({
    example: 'TRG-001',
    type: String,
    nullable: true,
    description: 'Cadena vacia o null borra el SKU.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sku?: string | null;

  @ApiPropertyOptional({ enum: MenuItemType, enumName: 'MenuItemType' })
  @IsOptional()
  @IsEnum(MenuItemType)
  itemType?: MenuItemType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  preparationStationId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @DietaryTagsInput()
  dietaryTags?: DietaryTag[];

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SORT_ORDER)
  sortOrder?: number;
}

export class ReorderMenuCategoriesDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  orderedCategoryIds!: string[];
}

export class ReorderMenuItemsDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  orderedItemIds!: string[];
}

export class UpsertCategoryTranslationDto {
  @ApiProperty({ example: 'Mains' })
  @TrimmedName(100)
  name!: string;
}

export class UpsertItemTranslationDto {
  @ApiProperty({ example: 'Pisco Sour' })
  @TrimmedName(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Pisco, lime and simple syrup.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

export class UpsertModifierTranslationDto {
  @ApiProperty({ example: 'Medium rare' })
  @TrimmedName(120)
  name!: string;
}

export class UpdateAvailabilityDto {
  @ApiProperty({
    description:
      'false marca el item o la opcion como agotado; true la reactiva.',
  })
  @IsBoolean()
  isAvailable!: boolean;
}

export class MenuItemAvailabilityResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuItemId!: string;

  @ApiProperty()
  isAvailable!: boolean;
}

const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIME_OF_DAY_MESSAGE = 'La hora debe tener el formato HH:mm (24 horas).';

export class CategoryAvailabilityInputDto {
  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    minItems: 1,
    maxItems: 7,
    description:
      'Dias de la semana (1 = lunes a 7 = domingo). Sin el campo o null = todos los dias.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days?: number[] | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '07:00',
    description:
      'Hora de inicio HH:mm (24 h). Va junto con until; ambos null = todo el dia.',
  })
  @IsOptional()
  @Matches(TIME_OF_DAY_PATTERN, { message: TIME_OF_DAY_MESSAGE })
  from?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '12:00',
    description:
      'Hora de termino HH:mm (24 h). Si es menor o igual que from, termina al dia siguiente (00:00 = fin del dia).',
  })
  @IsOptional()
  @Matches(TIME_OF_DAY_PATTERN, { message: TIME_OF_DAY_MESSAGE })
  until?: string | null;
}

export class SetCategoryAvailabilityDto {
  @ApiProperty({
    type: CategoryAvailabilityInputDto,
    nullable: true,
    description:
      'Ventana horaria de la categoria. null la quita. La clave es obligatoria.',
  })
  @ValidateIf((dto: SetCategoryAvailabilityDto) => dto.availability !== null)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => CategoryAvailabilityInputDto)
  availability!: CategoryAvailabilityInputDto | null;
}

export class CategoryAvailabilityResponseDto {
  @ApiProperty({ format: 'uuid' })
  menuCategoryId!: string;

  @ApiProperty({ format: 'uuid' })
  menuId!: string;

  @ApiProperty({ type: CategoryAvailabilityDto, nullable: true })
  availability!: CategoryAvailabilityDto | null;
}
