import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export const PASSWORD_RECOVERY_LOCALES = ['es', 'en'] as const;

export class ForgotPasswordDto {
  @ApiProperty({ example: 'admin@sazono.cl' })
  @Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim().toLowerCase() : undefined,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({
    enum: PASSWORD_RECOVERY_LOCALES,
    default: 'es',
    description: 'Idioma del correo con el enlace de recuperación.',
  })
  @IsOptional()
  @IsIn(PASSWORD_RECOVERY_LOCALES)
  locale?: (typeof PASSWORD_RECOVERY_LOCALES)[number];
}

export class ResetPasswordDto {
  @ApiProperty({
    description:
      'Token de un solo uso que viaja en el fragmento del enlace del correo (43 caracteres base64url).',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;

  @ApiProperty({ example: 'contraseña-nueva-segura', minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword!: string;
}

export class AcceptedResponseDto {
  @ApiProperty({ example: true })
  accepted!: boolean;
}

export class ResetResponseDto {
  @ApiProperty({ example: true })
  reset!: boolean;
}
