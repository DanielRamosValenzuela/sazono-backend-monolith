import { ApiPropertyOptional } from '@nestjs/swagger';
import { TableStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export const MAX_TABLE_CAPACITY = 24;

const MANUAL_TABLE_STATUSES = [
  TableStatus.AVAILABLE,
  TableStatus.DISABLED,
] as const;

export class UpdateTableDto {
  @ApiPropertyOptional({ example: 'M01', maxLength: 20 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional({ example: 'Mesa terraza 1', maxLength: 60 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ example: 4, minimum: 1, maximum: MAX_TABLE_CAPACITY })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_TABLE_CAPACITY)
  capacity?: number;

  @ApiPropertyOptional({
    enum: MANUAL_TABLE_STATUSES,
    enumName: 'ManualTableStatus',
    description:
      'DISABLED retira la mesa del servicio y del QR (exige que no tenga una cuenta abierta); AVAILABLE la vuelve a habilitar.',
  })
  @IsOptional()
  @IsIn(MANUAL_TABLE_STATUSES)
  status?: TableStatus;
}
