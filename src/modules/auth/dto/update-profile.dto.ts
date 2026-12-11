import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

const PHONE_PATTERN = /^\+?[0-9 ()-]{6,32}$/;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const blankToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') {
    return value;
  }

  const trimmed = value.trim();

  return trimmed === '' ? null : trimmed;
};

export class UpdateProfileDto {
  @ApiProperty({ example: 'Belén' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  firstName!: string;

  @ApiProperty({ example: 'Ríos' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  lastName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '+56 9 1234 5678',
    description: 'Teléfono de contacto. Vacío o null lo quita.',
  })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @Matches(PHONE_PATTERN, { message: 'El teléfono no es válido.' })
  phone?: string | null;
}
