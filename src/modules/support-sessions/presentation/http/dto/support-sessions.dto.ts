import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

export const SUPPORT_SESSION_REASON_MIN_LENGTH = 10;
export const SUPPORT_SESSION_REASON_MAX_LENGTH = 500;
export const SUPPORT_SESSION_LIST_MAX_LIMIT = 50;

export type SupportSessionStatus = 'ACTIVE' | 'ENDED' | 'EXPIRED';

export class StartSupportSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  restaurantId!: string;

  @ApiProperty({
    minLength: SUPPORT_SESSION_REASON_MIN_LENGTH,
    maxLength: SUPPORT_SESSION_REASON_MAX_LENGTH,
    description:
      'Por qué se entra al restaurante. Queda en la auditoría y el dueño del restaurante lo ve.',
  })
  @TrimmedString({ max: SUPPORT_SESSION_REASON_MAX_LENGTH })
  @MinLength(SUPPORT_SESSION_REASON_MIN_LENGTH)
  reason!: string;
}

export class ListSupportSessionsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  restaurantId?: string;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: SUPPORT_SESSION_LIST_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SUPPORT_SESSION_LIST_MAX_LIMIT)
  limit?: number;
}

export class SupportSessionRestaurantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;
}

export class StartSupportSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty({
    description:
      'Token de acceso de 30 minutos, sin refresh. Solo lectura sobre el restaurante.',
  })
  accessToken!: string;

  @ApiProperty({ example: '2026-12-09T18:30:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ type: SupportSessionRestaurantDto })
  restaurant!: SupportSessionRestaurantDto;

  @ApiProperty()
  operatorFirstName!: string;
}

export class EndSupportSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty({ example: '2026-12-09T18:10:00.000Z' })
  endedAt!: string;
}

export class SupportSessionOperatorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;
}

export class SupportSessionItemDto {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty({ type: SupportSessionRestaurantDto })
  restaurant!: SupportSessionRestaurantDto;

  @ApiProperty({ type: SupportSessionOperatorDto })
  operator!: SupportSessionOperatorDto;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ example: '2026-12-09T18:00:00.000Z' })
  startedAt!: string;

  @ApiProperty({ example: '2026-12-09T18:30:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ type: String, nullable: true })
  endedAt!: string | null;

  @ApiProperty({ enum: ['ACTIVE', 'ENDED', 'EXPIRED'] })
  status!: SupportSessionStatus;
}

export class ListSupportSessionsResponseDto {
  @ApiProperty({ type: [SupportSessionItemDto] })
  items!: SupportSessionItemDto[];
}
