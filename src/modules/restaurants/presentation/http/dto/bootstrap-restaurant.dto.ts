import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsTimeZone,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsContactPhone } from '../../../../../common/validation/phone';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';
import { RESTAURANT_COUNTRIES } from '../../../domain/country';

export const RESTAURANT_LANGUAGES = ['es', 'en'] as const;
export const RESTAURANT_CURRENCIES = [
  'CLP',
  'USD',
  'EUR',
  'MXN',
  'COP',
  'PEN',
  'ARS',
  'UYU',
] as const;
export const RESTAURANT_MAX_BRANCH_QUOTA = 100;

class RestaurantBootstrapInputDto {
  @ApiProperty({ example: 'Sazono Demo Providencia', maxLength: 120 })
  @TrimmedString({ max: 120 })
  name!: string;

  @ApiProperty({
    example: 'Sazono Demo SpA',
    required: false,
    maxLength: 160,
  })
  @IsOptional()
  @TrimmedString({ max: 160, allowEmpty: true })
  legalName?: string;

  @ApiProperty({
    example: 'CL',
    required: false,
    enum: RESTAURANT_COUNTRIES,
  })
  @IsOptional()
  @IsIn(RESTAURANT_COUNTRIES)
  country?: string;

  @ApiProperty({
    example: '77.072.745-6',
    required: false,
    maxLength: 20,
    description: 'ID tributario. En Chile se valida como RUT.',
  })
  @IsOptional()
  @TrimmedString({ max: 20, allowEmpty: true })
  taxId?: string;

  @ApiProperty({
    example: '+56912345678',
    required: false,
    description:
      'Telefono de contacto del negocio. Se guarda en forma canonica (+56912345678). Vacio equivale a no enviarlo.',
  })
  @IsOptional()
  @IsContactPhone()
  contactPhone?: string;

  @ApiProperty({ example: 'es', enum: RESTAURANT_LANGUAGES })
  @IsIn(RESTAURANT_LANGUAGES)
  defaultLanguage = 'es';

  @ApiProperty({ example: 'America/Santiago' })
  @IsString()
  @IsTimeZone()
  timezone = 'America/Santiago';

  @ApiProperty({ example: 'CLP', enum: RESTAURANT_CURRENCIES })
  @IsIn(RESTAURANT_CURRENCIES)
  currency = 'CLP';

  @ApiProperty({
    example: 1,
    required: false,
    description:
      'Cantidad de sucursales que este restaurante puede crear (segun lo acordado en el onboarding). Por defecto 1.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(RESTAURANT_MAX_BRANCH_QUOTA)
  branchQuota?: number;
}

class FirstAdminBootstrapInputDto {
  @ApiProperty({ example: 'admin@sazonodemo.cl' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'Sazono1234!' })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: 'Daniel', maxLength: 80 })
  @TrimmedString({ max: 80 })
  firstName!: string;

  @ApiProperty({ example: 'Perez', maxLength: 80 })
  @TrimmedString({ max: 80 })
  lastName!: string;
}

export class BootstrapRestaurantDto {
  @ApiProperty({ type: RestaurantBootstrapInputDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => RestaurantBootstrapInputDto)
  restaurant!: RestaurantBootstrapInputDto;

  @ApiProperty({ type: FirstAdminBootstrapInputDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => FirstAdminBootstrapInputDto)
  admin!: FirstAdminBootstrapInputDto;
}

class BootstrapRestaurantFirstAdminResponseDto {
  @ApiProperty({ format: 'uuid' })
  authUserId!: string;

  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;
}

export class BootstrapRestaurantResponseDto {
  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty()
  restaurantName!: string;

  @ApiProperty({
    example: 'sazono-demo-providencia',
    description:
      'Identificador de la pantalla de login exclusiva de este restaurante (/r/:slug/login).',
  })
  restaurantSlug!: string;

  @ApiProperty({ example: 1 })
  branchQuota!: number;

  @ApiProperty({ type: BootstrapRestaurantFirstAdminResponseDto })
  firstAdmin!: BootstrapRestaurantFirstAdminResponseDto;
}
