import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeadIntent, LeadStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PHONE_PATTERN } from '../../../../../common/validation/phone';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateLeadDto {
  @ApiProperty({ example: 'Ana Diaz', maxLength: 120 })
  @TrimmedString({ max: 120 })
  name!: string;

  @ApiProperty({ example: 'ana@mirestaurante.cl' })
  @Transform(trim)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ example: '+56912345678' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(PHONE_PATTERN, {
    message: 'phone debe ser un telefono valido.',
  })
  phone?: string;

  @ApiPropertyOptional({ example: 'Mi Restaurante' })
  @IsOptional()
  @TrimmedString({ max: 160, allowEmpty: true })
  businessName?: string;

  @ApiProperty({ enum: LeadIntent, enumName: 'LeadIntent' })
  @IsEnum(LeadIntent)
  intent!: LeadIntent;

  @ApiPropertyOptional({
    example: 'Nos interesa probar Sazono en 2 sucursales.',
  })
  @IsOptional()
  @TrimmedString({ max: 2000, allowEmpty: true })
  message?: string;

  @ApiPropertyOptional({
    description:
      'Campo trampa para bots: el formulario lo deja oculto y vacio. Si llega con texto, el lead se descarta en silencio.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

export class UpdateLeadStatusDto {
  @ApiProperty({ enum: LeadStatus, enumName: 'LeadStatus' })
  @IsEnum(LeadStatus)
  status!: LeadStatus;
}

export class LeadSummaryResponseDto {
  @ApiProperty()
  NEW!: number;

  @ApiProperty()
  CONTACTED!: number;

  @ApiProperty()
  CLOSED!: number;

  @ApiProperty()
  total!: number;
}

export class LeadResponseDto {
  @ApiProperty({ format: 'uuid' })
  leadId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ nullable: true, required: false })
  phone!: string | null;

  @ApiProperty({ nullable: true, required: false })
  businessName!: string | null;

  @ApiProperty({ enum: LeadIntent, enumName: 'LeadIntent' })
  intent!: LeadIntent;

  @ApiProperty({ nullable: true, required: false })
  message!: string | null;

  @ApiProperty({ enum: LeadStatus, enumName: 'LeadStatus' })
  status!: LeadStatus;

  @ApiProperty()
  createdAt!: string;
}

export class ListLeadsQueryDto {
  @ApiPropertyOptional({
    example: 'ana',
    description: 'Busca por nombre, email, negocio o telefono.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: LeadStatus, enumName: 'LeadStatus' })
  @IsOptional()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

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

export class PaginatedLeadsResponseDto {
  @ApiProperty({ type: () => [LeadResponseDto] })
  items!: LeadResponseDto[];

  @ApiProperty({ example: 12 })
  total!: number;

  @ApiProperty({ example: 50 })
  limit!: number;

  @ApiProperty({ example: 0 })
  offset!: number;
}
