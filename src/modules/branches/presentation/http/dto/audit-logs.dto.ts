import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const AUDIT_SOURCES = ['STAFF', 'PLATFORM', 'SYSTEM'] as const;

export type AuditSource = (typeof AUDIT_SOURCES)[number];

export class ListAuditLogsQueryDto {
  @ApiPropertyOptional({
    example: '2026-11-01T03:00:00.000Z',
    description:
      'Instante ISO 8601 o fecha YYYY-MM-DD; una fecha se interpreta como el inicio de ese dia en la zona horaria de la sucursal.',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-01T02:59:59.999Z',
    description:
      'Instante ISO 8601 o fecha YYYY-MM-DD; una fecha incluye ese dia completo en la zona horaria de la sucursal.',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ example: 'ORDER_CANCELLED' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[A-Z0-9_]+$/)
  action?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorStaffUserId?: string;

  @ApiPropertyOptional({ example: 'Order' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  entityType?: string;

  @ApiPropertyOptional({
    enum: AUDIT_SOURCES,
    description:
      'STAFF: acciones de personas del restaurante; PLATFORM: cambios hechos por el equipo de Sazono; SYSTEM: automatismos, comensales sin sesion y dispositivos.',
  })
  @IsOptional()
  @IsIn(AUDIT_SOURCES)
  source?: AuditSource;

  @ApiPropertyOptional({
    description: 'Valor nextCursor de la pagina anterior.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AuditLogBillResponseDto {
  @ApiProperty({ nullable: true, type: Number })
  number!: number | null;

  @ApiProperty({ nullable: true, type: String })
  tableName!: string | null;

  @ApiProperty()
  isCounter!: boolean;

  @ApiProperty({ nullable: true, type: Number })
  ticketNumber!: number | null;
}

export class AuditLogEntryResponseDto {
  @ApiProperty({ format: 'uuid' })
  auditLogId!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ example: 'ORDER_CANCELLED' })
  action!: string;

  @ApiProperty({ example: 'Order' })
  entityType!: string;

  @ApiProperty()
  entityId!: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  actorStaffUserId!: string | null;

  @ApiProperty({
    nullable: true,
    example: 'Ana Diaz',
    description:
      'Nombre del staff (filas STAFF). En las filas PLATFORM con action SUPPORT_SESSION_* es solo el nombre de pila del operador de soporte; en las demás filas PLATFORM es null.',
  })
  actorName!: string | null;

  @ApiProperty({ enum: Role, enumName: 'Role', nullable: true })
  actorRole!: Role | null;

  @ApiProperty({ enum: AUDIT_SOURCES })
  actorKind!: AuditSource;

  @ApiProperty({ nullable: true })
  reason!: string | null;

  @ApiProperty({ nullable: true, type: Object })
  before!: Prisma.JsonValue | null;

  @ApiProperty({ nullable: true, type: Object })
  after!: Prisma.JsonValue | null;

  @ApiProperty({ type: AuditLogBillResponseDto, nullable: true })
  bill!: AuditLogBillResponseDto | null;
}

export class ListAuditLogsResponseDto {
  @ApiProperty({ type: [AuditLogEntryResponseDto] })
  items!: AuditLogEntryResponseDto[];

  @ApiProperty({ nullable: true })
  nextCursor!: string | null;
}
