import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RestaurantStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ListRestaurantsQueryDto {
  @ApiPropertyOptional({
    example: 'sazono',
    description:
      'Busca por nombre, razon social, slug, RUT (con o sin puntos), nombre de sucursal, el correo completo de una persona del equipo o el telefono de contacto (solo coincidencia exacta, con o sin +56, espacios o guiones).',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: RestaurantStatus, enumName: 'RestaurantStatus' })
  @IsOptional()
  @IsEnum(RestaurantStatus)
  status?: RestaurantStatus;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  offset?: number;
}

export class RestaurantSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty({ example: 'Sazono Bistro' })
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  legalName!: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    example: '+56912345678',
    description: 'Telefono de contacto del negocio, en forma canonica.',
  })
  contactPhone!: string | null;

  @ApiProperty({ example: 'sazono-bistro' })
  slug!: string;

  @ApiProperty({ example: 1 })
  branchQuota!: number;

  @ApiProperty({ enum: RestaurantStatus, enumName: 'RestaurantStatus' })
  status!: RestaurantStatus;

  @ApiProperty({ example: 'CLP' })
  currency!: string;

  @ApiProperty({ example: 'CL' })
  country!: string;

  @ApiProperty({ example: 'America/Santiago' })
  timezone!: string;

  @ApiProperty({ example: 'es' })
  defaultLanguage!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ example: 2 })
  branchCount!: number;

  @ApiProperty({ example: 5 })
  staffCount!: number;
}

export class PaginatedRestaurantsResponseDto {
  @ApiProperty({ type: () => [RestaurantSummaryResponseDto] })
  items!: RestaurantSummaryResponseDto[];

  @ApiProperty({ example: 2 })
  total!: number;

  @ApiProperty({ example: 50 })
  limit!: number;

  @ApiProperty({ example: 0 })
  offset!: number;
}
