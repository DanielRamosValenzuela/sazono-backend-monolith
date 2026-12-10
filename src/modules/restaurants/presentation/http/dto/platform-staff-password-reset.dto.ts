import { ApiProperty } from '@nestjs/swagger';
import { MinLength } from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

export const PLATFORM_STAFF_RESET_REASON_MIN_LENGTH = 10;
export const PLATFORM_STAFF_RESET_REASON_MAX_LENGTH = 500;
export const PLATFORM_STAFF_RESET_EMAIL_MAX_LENGTH = 254;

export class PlatformStaffPasswordResetDto {
  @ApiProperty({
    minLength: PLATFORM_STAFF_RESET_REASON_MIN_LENGTH,
    maxLength: PLATFORM_STAFF_RESET_REASON_MAX_LENGTH,
    description:
      'Por qué se restablece el acceso y cómo se verificó la identidad de la persona. Queda en la auditoría y el dueño del restaurante lo ve.',
  })
  @TrimmedString({ max: PLATFORM_STAFF_RESET_REASON_MAX_LENGTH })
  @MinLength(PLATFORM_STAFF_RESET_REASON_MIN_LENGTH)
  reason!: string;

  @ApiProperty({
    maxLength: PLATFORM_STAFF_RESET_EMAIL_MAX_LENGTH,
    description:
      'Correo de la cuenta, escrito de nuevo por quien opera. Debe coincidir (sin distinguir mayúsculas) con el correo real de la identidad.',
  })
  @TrimmedString({ max: PLATFORM_STAFF_RESET_EMAIL_MAX_LENGTH })
  confirmEmail!: string;
}

export class PlatformStaffPasswordResetResponseDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty({
    description: 'Correo de la cuenta cuya clave se restableció.',
  })
  email!: string;

  @ApiProperty({
    description:
      'Contraseña temporal generada por el servidor. Solo viene en esta respuesta, no se guarda ni se puede volver a consultar.',
  })
  temporaryPassword!: string;
}
