import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeadIntent, LeadStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateLeadDto {
  @ApiProperty({ example: 'Ana Diaz' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'ana@mirestaurante.cl' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({ example: '+56912345678' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @ApiPropertyOptional({ example: 'Mi Restaurante' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  businessName?: string;

  @ApiProperty({ enum: LeadIntent, enumName: 'LeadIntent' })
  @IsEnum(LeadIntent)
  intent!: LeadIntent;

  @ApiPropertyOptional({
    example: 'Nos interesa probar Sazono en 2 sucursales.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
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

export class ListLeadsQueryDto {
  @ApiPropertyOptional({ enum: LeadStatus, enumName: 'LeadStatus' })
  @IsOptional()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  take?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number;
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
