import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BranchStatus, PlatformRole } from '@prisma/client';
import { LoginProfileType } from './login.dto';

export class StaffBranchRoleDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty()
  role!: string;

  @ApiProperty({ enum: BranchStatus, enumName: 'BranchStatus' })
  branchStatus!: BranchStatus;
}

export class ViewAsDto {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty()
  restaurantName!: string;

  @ApiProperty()
  operatorFirstName!: string;

  @ApiProperty({ example: '2026-12-09T18:30:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ example: true })
  readOnly!: true;
}

export class AuthenticatedProfileDto {
  @ApiProperty({ format: 'uuid' })
  authIdentityId!: string;

  @ApiProperty({ enum: LoginProfileType })
  profileType!: LoginProfileType;

  @ApiProperty({ format: 'uuid' })
  profileId!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'URL pública de la foto de perfil, o null si no tiene.',
  })
  avatarUrl?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  phone?: string | null;

  @ApiProperty({ format: 'uuid', required: false, nullable: true })
  restaurantId!: string | null;

  @ApiProperty({ type: [StaffBranchRoleDto] })
  branchRoles!: StaffBranchRoleDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Solo perfiles staff: slug del restaurante, para armar el enlace de ingreso del equipo.',
  })
  restaurantSlug?: string | null;

  @ApiPropertyOptional({
    enum: PlatformRole,
    enumName: 'PlatformRole',
    description:
      'Solo administradores de plataforma: OWNER (todo) o SUPPORT (solo lectura de soporte).',
  })
  platformRole?: PlatformRole;

  @ApiPropertyOptional({
    description: 'Solo perfiles staff: indica si ya configuró un PIN.',
  })
  hasPin?: boolean;

  @ApiPropertyOptional({
    description:
      'Solo perfiles staff: true cuando es ADMIN de todas las sucursales del restaurante (puede gestionar pasarelas de pago y crear sucursales).',
  })
  isRestaurantOwner?: boolean;

  @ApiPropertyOptional({
    type: ViewAsDto,
    description:
      'Solo en una sesión de soporte ("Ver como"): el restaurante que se está viendo en solo lectura. El perfil es un staff sintético ADMIN de todas las sucursales.',
  })
  viewAs?: ViewAsDto;
}

export class AuthResponseDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty()
  refreshToken!: string;

  @ApiProperty({ example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({ example: '8h' })
  expiresIn!: string;

  @ApiProperty({ example: '2026-07-14T18:00:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ type: AuthenticatedProfileDto })
  user!: AuthenticatedProfileDto;
}
