import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, StaffUserStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

class StaffBranchRoleInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ enum: Role, enumName: 'Role' })
  @IsEnum(Role)
  role!: Role;
}

export class CreateStaffUserDto {
  @ApiProperty({ example: 'ana@sazonodemo.cl' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({
    example: 'Temporal123!',
    description:
      'Opcional si el email ya existe en la identidad base compartida. Obligatorio para nuevas identidades.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  @ApiProperty({ example: 'Ana', maxLength: 80 })
  @TrimmedString({ max: 80 })
  firstName!: string;

  @ApiProperty({ example: 'Diaz', maxLength: 80 })
  @TrimmedString({ max: 80 })
  lastName!: string;

  @ApiProperty({ type: [StaffBranchRoleInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StaffBranchRoleInputDto)
  branchRoles!: StaffBranchRoleInputDto[];
}

export class UpdateStaffUserDto {
  @ApiPropertyOptional({ example: 'Ana', maxLength: 80 })
  @IsOptional()
  @TrimmedString({ max: 80 })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Diaz', maxLength: 80 })
  @IsOptional()
  @TrimmedString({ max: 80 })
  lastName?: string;

  @ApiPropertyOptional({
    enum: [StaffUserStatus.ACTIVE, StaffUserStatus.DISABLED],
    description: 'Solo se permite ACTIVE o DISABLED.',
  })
  @IsOptional()
  @IsIn([StaffUserStatus.ACTIVE, StaffUserStatus.DISABLED])
  status?: StaffUserStatus;

  @ApiPropertyOptional({
    type: [StaffBranchRoleInputDto],
    description:
      'Si se envia, reemplaza el set completo de roles activos del usuario.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StaffBranchRoleInputDto)
  branchRoles?: StaffBranchRoleInputDto[];
}

export class ResetStaffPasswordDto {
  @ApiPropertyOptional({
    example: 'Temporal123!',
    description:
      'Contraseña nueva. Si se omite, el servidor genera una temporal de 12 caracteres y la devuelve una sola vez.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword?: string;
}

export class ResetStaffPasswordResponseDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Contraseña temporal generada por el servidor. Solo viene cuando la solicitud no trajo newPassword y no se puede volver a consultar.',
  })
  temporaryPassword!: string | null;
}

class StaffBranchRoleResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty({ enum: Role, enumName: 'Role' })
  role!: Role;
}

export class StaffUserResponseDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty({ format: 'uuid' })
  authUserId!: string;

  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty({ nullable: true, required: false })
  email!: string | null;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;

  @ApiProperty({ enum: StaffUserStatus, enumName: 'StaffUserStatus' })
  status!: StaffUserStatus;

  @ApiProperty({ type: [StaffBranchRoleResponseDto] })
  branchRoles!: StaffBranchRoleResponseDto[];

  @ApiPropertyOptional({
    description:
      'Solo en el listado: indica si el usuario ya configuró un PIN (sin exponer el PIN).',
  })
  hasPin?: boolean;
}
