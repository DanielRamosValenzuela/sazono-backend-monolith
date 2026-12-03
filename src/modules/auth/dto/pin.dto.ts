import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Matches,
} from 'class-validator';

const PIN_PATTERN = /^\d{4,6}$/;

export class SetPinDto {
  @ApiProperty({ example: '4827' })
  @Matches(PIN_PATTERN, { message: 'El PIN debe tener entre 4 y 6 digitos.' })
  pin!: string;

  @ApiPropertyOptional({
    description:
      'Obligatoria para reemplazar un PIN existente, salvo justo después de iniciar sesión con contraseña.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(72)
  currentPassword?: string;
}

export class PinLoginDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  staffUserId!: string;

  @ApiProperty({ example: '1234' })
  @Matches(PIN_PATTERN, { message: 'El PIN debe tener entre 4 y 6 digitos.' })
  pin!: string;
}
