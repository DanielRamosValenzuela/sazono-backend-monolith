import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BranchStatus } from '@prisma/client';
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
    description: 'Solo perfiles staff: indica si ya configuró un PIN.',
  })
  hasPin?: boolean;

  @ApiPropertyOptional({
    description:
      'Solo perfiles staff: true cuando es ADMIN de todas las sucursales del restaurante (puede gestionar pasarelas de pago y crear sucursales).',
  })
  isRestaurantOwner?: boolean;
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
