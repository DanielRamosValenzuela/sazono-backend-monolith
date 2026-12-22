import { ApiProperty } from '@nestjs/swagger';
import {
  BranchStatus,
  EmailOutboxStatus,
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

export class RestaurantDetailStaffResetEmailDto {
  @ApiProperty({ enum: EmailOutboxStatus, enumName: 'EmailOutboxStatus' })
  status!: EmailOutboxStatus;

  @ApiProperty({ example: 1 })
  attempts!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ nullable: true, required: false })
  sentAt!: string | null;
}

export class RestaurantDetailStaffPushDeviceDto {
  @ApiProperty({ example: 'android' })
  platform!: string;

  @ApiProperty()
  soundEnabled!: boolean;

  @ApiProperty()
  lastSeenAt!: string;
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

  @ApiProperty({
    description:
      'Administra todas las sucursales activas del restaurante (el administrador principal).',
  })
  isRestaurantOwner!: boolean;

  @ApiProperty()
  hasPin!: boolean;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Bloqueo del PIN de ingreso, solo si sigue vigente.',
  })
  pinLockedUntil!: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Bloqueo del PIN de aprobacion, solo si sigue vigente.',
  })
  approvalPinLockedUntil!: string | null;

  @ApiProperty({
    example: 0,
    description:
      'Segundos que faltan para que se libere el bloqueo de ingreso por correo y contrasena (0 = sin bloqueo). Se lee de la memoria de esta instancia del servidor.',
  })
  emailLoginLockedSeconds!: number;

  @ApiProperty({
    nullable: true,
    required: false,
    description:
      'Ultima vez que se emitio o renovo una sesion de esta persona. Solo hay datos de los ultimos 31 dias aproximadamente: nulo significa sin sesion reciente, no necesariamente que nunca ingreso.',
  })
  lastActiveAt!: string | null;

  @ApiProperty({
    type: RestaurantDetailStaffResetEmailDto,
    nullable: true,
    required: false,
    description:
      'Ultimo correo de recuperacion de contrasena de las ultimas 24 horas. Sin el enlace ni el detalle del error del proveedor.',
  })
  lastResetEmail!: RestaurantDetailStaffResetEmailDto | null;

  @ApiProperty({
    example: 0,
    description:
      'Solicitudes de recuperacion de contrasena de la ultima hora. El tope es 3 por hora por persona.',
  })
  resetRequestsLastHour!: number;

  @ApiProperty({
    type: [RestaurantDetailStaffPushDeviceDto],
    description:
      'Dispositivos con notificaciones push registrados (maximo 10), el mas reciente primero. Nunca incluye el token del dispositivo.',
  })
  pushDevices!: RestaurantDetailStaffPushDeviceDto[];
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

  @ApiProperty({
    nullable: true,
    required: false,
    example: '+56912345678',
    description:
      'Telefono de contacto del negocio, en forma canonica. Lo ven todos los roles de plataforma.',
  })
  contactPhone!: string | null;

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

  @ApiProperty({
    example: '2027-01',
    description: 'Mes desde el que regiria un cambio de comision.',
  })
  platformFeeNextMonth!: string;

  @ApiProperty({ example: 150, nullable: true, type: Number })
  platformFeeScheduledBps!: number | null;

  @ApiProperty({ enum: RestaurantStatus, enumName: 'RestaurantStatus' })
  status!: RestaurantStatus;

  @ApiProperty({ example: 'CL' })
  country!: string;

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
