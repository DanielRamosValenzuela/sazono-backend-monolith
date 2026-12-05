import { ApiProperty } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export const STAFF_ALERT_MAX_LENGTH = 140;
export const STAFF_ALERT_MAX_TARGET_ROLES = 6;

const SAFE_MESSAGE_PATTERN =
  /^[^\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]+$/u;

const normalizeMessage = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim().replace(/ {2,}/g, ' ') : value;

export class CreateStaffAlertDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({
    minLength: 1,
    maxLength: STAFF_ALERT_MAX_LENGTH,
    example: 'Agotado: salmón',
  })
  @Transform(normalizeMessage)
  @IsString()
  @MinLength(1)
  @MaxLength(STAFF_ALERT_MAX_LENGTH)
  @Matches(SAFE_MESSAGE_PATTERN, {
    message:
      'message: no puede contener saltos de línea, tabulaciones ni caracteres de control',
  })
  message!: string;

  @ApiProperty({
    enum: Role,
    isArray: true,
    minItems: 1,
    maxItems: STAFF_ALERT_MAX_TARGET_ROLES,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STAFF_ALERT_MAX_TARGET_ROLES)
  @ArrayUnique()
  @IsEnum(Role, { each: true })
  targetRoles!: Role[];
}

export class ListStaffAlertsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

export class StaffAlertSenderDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty({ example: 'Ana Pérez' })
  name!: string;

  @ApiProperty({ enum: Role })
  role!: Role;
}

export class StaffAlertResponseDto {
  @ApiProperty({ format: 'uuid' })
  alertId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty({ enum: Role, isArray: true })
  targetRoles!: Role[];

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: StaffAlertSenderDto })
  sender!: StaffAlertSenderDto;

  @ApiProperty({
    description: 'Verdadero cuando el aviso lo envió la persona que consulta.',
  })
  mine!: boolean;
}
