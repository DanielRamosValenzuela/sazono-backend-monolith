import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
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
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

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
  @IsString()
  @MaxLength(120)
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
  minSelect?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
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
  sortOrder?: number;
}

export class UpdateModifierGroupDto {
  @ApiPropertyOptional({ example: 'Elige tu acompañamiento' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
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
  minSelect?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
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
  sortOrder?: number;
}

export class CreateModifierOptionDto {
  @ApiProperty({ example: 'Papas fritas' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: '0' })
  @IsOptional()
  @IsNumberString()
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
  sortOrder?: number;
}

export class UpdateModifierOptionDto {
  @ApiPropertyOptional({ example: 'Papas fritas' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: '0' })
  @IsOptional()
  @IsNumberString()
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

class TranslationResponseDto {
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

export class MenuPublishWarningDto {
  @ApiProperty({ example: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE' })
  code!: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE';

  @ApiProperty()
  optionName!: string;

  @ApiProperty()
  groupName!: string;
}

export class PublishMenuResponseDto extends MenuDetailResponseDto {
  @ApiProperty({ type: [MenuPublishWarningDto] })
  warnings!: MenuPublishWarningDto[];
}

class QrMenuItemResponseDto extends OmitType(MenuItemSummaryResponseDto, [
  'sku',
  'preparationStation',
] as const) {}

class QrMenuCategoryResponseDto extends OmitType(
  MenuCategoryDetailResponseDto,
  ['items'] as const,
) {
  @ApiProperty({ type: [QrMenuItemResponseDto] })
  items!: QrMenuItemResponseDto[];
}

export class QrMenuTableDto {
  @ApiProperty({ example: 'M01' })
  code!: string;

  @ApiProperty({ example: 'Mesa 1' })
  name!: string;
}

export class QrMenuResponseDto extends OmitType(MenuDetailResponseDto, [
  'categories',
] as const) {
  @ApiProperty({ type: [QrMenuCategoryResponseDto] })
  categories!: QrMenuCategoryResponseDto[];

  @ApiProperty()
  qrOrderingEnabled!: boolean;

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
  @IsString()
  @MaxLength(80)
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
  @IsString()
  @MaxLength(80)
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
}

export class CreateMenuDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ example: 'Carta invierno 2026' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'es' })
  @IsString()
  @MaxLength(10)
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
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Pisco, limon, goma y clara.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ example: '5900' })
  @IsNumberString()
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

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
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
  @ApiPropertyOptional({ example: 'Pisco Sour' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Pisco, limon, goma y clara.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({ example: '5900' })
  @IsOptional()
  @IsNumberString()
  price?: string;

  @ApiPropertyOptional({ example: 'TRG-001' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sku?: string;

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

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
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
  @IsString()
  @MaxLength(100)
  name!: string;
}

export class UpsertItemTranslationDto {
  @ApiProperty({ example: 'Pisco Sour' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Pisco, lime and simple syrup.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}
