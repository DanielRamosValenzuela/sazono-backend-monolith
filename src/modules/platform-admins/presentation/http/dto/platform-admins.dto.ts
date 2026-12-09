import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

const MUTABLE_STATUSES = [
  PlatformAdminStatus.ACTIVE,
  PlatformAdminStatus.DISABLED,
] as const;

export class CreatePlatformAdminDto {
  @ApiProperty({ example: 'soporte@sazono.cl', maxLength: 254 })
  @Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim().toLowerCase() : undefined,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'Camila', maxLength: 80 })
  @TrimmedString({ max: 80 })
  firstName!: string;

  @ApiProperty({ example: 'Rojas', maxLength: 80 })
  @TrimmedString({ max: 80 })
  lastName!: string;

  @ApiProperty({
    example: 'Temporal-2026!',
    minLength: 8,
    maxLength: 72,
    description:
      'Contraseña inicial. Nunca se devuelve ni se registra; la persona debe cambiarla al entrar.',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;

  @ApiPropertyOptional({
    enum: [PlatformRole.SUPPORT],
    default: PlatformRole.SUPPORT,
    description:
      'Solo se pueden crear cuentas SUPPORT; un propietario se asciende después con PATCH.',
  })
  @IsOptional()
  @IsIn([PlatformRole.SUPPORT])
  role?: typeof PlatformRole.SUPPORT;
}

export class UpdatePlatformAdminDto {
  @ApiPropertyOptional({ enum: MUTABLE_STATUSES })
  @IsOptional()
  @IsIn(MUTABLE_STATUSES)
  status?: (typeof MUTABLE_STATUSES)[number];

  @ApiPropertyOptional({ enum: PlatformRole, enumName: 'PlatformRole' })
  @IsOptional()
  @IsIn(Object.values(PlatformRole))
  role?: PlatformRole;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PlatformAdminResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'soporte@sazono.cl' })
  email!: string;

  @ApiProperty({ example: 'Camila' })
  firstName!: string;

  @ApiProperty({ example: 'Rojas' })
  lastName!: string;

  @ApiProperty({ enum: PlatformRole, enumName: 'PlatformRole' })
  role!: PlatformRole;

  @ApiProperty({ enum: PlatformAdminStatus, enumName: 'PlatformAdminStatus' })
  status!: PlatformAdminStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ description: 'true si la fila es la cuenta que consulta.' })
  isSelf!: boolean;
}

export class PlatformAdminsListResponseDto {
  @ApiProperty({ type: [PlatformAdminResponseDto] })
  items!: PlatformAdminResponseDto[];
}
