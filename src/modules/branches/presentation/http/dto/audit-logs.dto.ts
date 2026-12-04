import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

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

  @ApiProperty({ nullable: true, example: 'Ana Diaz' })
  actorName!: string | null;

  @ApiProperty({ enum: Role, enumName: 'Role', nullable: true })
  actorRole!: Role | null;

  @ApiProperty({ nullable: true })
  reason!: string | null;

  @ApiProperty({ nullable: true, type: Object })
  before!: Prisma.JsonValue | null;

  @ApiProperty({ nullable: true, type: Object })
  after!: Prisma.JsonValue | null;
}

export class ListAuditLogsResponseDto {
  @ApiProperty({ type: [AuditLogEntryResponseDto] })
  items!: AuditLogEntryResponseDto[];

  @ApiProperty({ nullable: true })
  nextCursor!: string | null;
}
