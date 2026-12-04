import { ApiProperty } from '@nestjs/swagger';
import {
  BranchStatus,
  RestaurantStatus,
  Role,
  StaffUserStatus,
} from '@prisma/client';

export class RestaurantDetailBranchDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: 'Providencia' })
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  address!: string | null;

  @ApiProperty({ enum: BranchStatus, enumName: 'BranchStatus' })
  status!: BranchStatus;
}

export class RestaurantDetailStaffBranchRoleDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: 'Providencia' })
  branchName!: string;

  @ApiProperty({ enum: Role, enumName: 'Role' })
  role!: Role;
}

export class RestaurantDetailStaffDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty({ nullable: true, required: false })
  email!: string | null;

  @ApiProperty({ example: 'Ana' })
  firstName!: string;

  @ApiProperty({ example: 'Diaz' })
  lastName!: string;

  @ApiProperty({ enum: StaffUserStatus, enumName: 'StaffUserStatus' })
  status!: StaffUserStatus;

  @ApiProperty({ type: [RestaurantDetailStaffBranchRoleDto] })
  branchRoles!: RestaurantDetailStaffBranchRoleDto[];
}

export class RestaurantDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  restaurantId!: string;

  @ApiProperty({ example: 'Sazono Bistro' })
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  legalName!: string | null;

  @ApiProperty({ nullable: true, required: false, example: '76.086.428-5' })
  taxId!: string | null;

  @ApiProperty({ nullable: true, required: false })
  businessActivity!: string | null;

  @ApiProperty({ nullable: true, required: false })
  legalAddress!: string | null;

  @ApiProperty({ nullable: true, required: false })
  legalCommune!: string | null;

  @ApiProperty({ nullable: true, required: false })
  legalCity!: string | null;

  @ApiProperty({ nullable: true, required: false })
  economicActivityCode!: number | null;

  @ApiProperty({ example: 'sazono-bistro' })
  slug!: string;

  @ApiProperty({ example: 1 })
  branchQuota!: number;

  @ApiProperty({
    example: 1,
    description: 'Sucursales existentes del restaurante (activas e inactivas).',
  })
  branchCount!: number;

  @ApiProperty({
    example: 100,
    description:
      'Comision de plataforma en puntos base (100 = 1%) que se cobra sobre las ventas netas.',
  })
  platformFeeBps!: number;

  @ApiProperty({ enum: RestaurantStatus, enumName: 'RestaurantStatus' })
  status!: RestaurantStatus;

  @ApiProperty({ example: 'CLP' })
  currency!: string;

  @ApiProperty({ example: 'America/Santiago' })
  timezone!: string;

  @ApiProperty({ example: 'es' })
  defaultLanguage!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ type: [RestaurantDetailBranchDto] })
  branches!: RestaurantDetailBranchDto[];

  @ApiProperty({ type: [RestaurantDetailStaffDto] })
  staff!: RestaurantDetailStaffDto[];
}
