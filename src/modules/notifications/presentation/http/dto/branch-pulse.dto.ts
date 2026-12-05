import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  BRANCH_PULSE_TOPICS,
  PULSE_DEFAULT_WAIT_SECONDS,
  PULSE_MAX_WAIT_SECONDS,
  type BranchPulseTopic,
} from '../../../domain/branch-pulse';

export class BranchPulseQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
    description:
      'Cursor devuelto por la llamada anterior. Sin cursor responde de inmediato con el cursor actual.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  cursor?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: PULSE_MAX_WAIT_SECONDS,
    default: PULSE_DEFAULT_WAIT_SECONDS,
    description:
      'Segundos que el servidor espera por cambios antes de responder vacío.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(PULSE_MAX_WAIT_SECONDS)
  wait?: number;
}

export class BranchPulseResponseDto {
  @ApiProperty({
    description:
      'Falso solo cuando el canal en vivo está apagado en el servidor.',
  })
  enabled!: boolean;

  @ApiProperty({ description: 'Se envía tal cual en la siguiente llamada.' })
  cursor!: number;

  @ApiProperty({ enum: BRANCH_PULSE_TOPICS, isArray: true })
  changed!: BranchPulseTopic[];
}
