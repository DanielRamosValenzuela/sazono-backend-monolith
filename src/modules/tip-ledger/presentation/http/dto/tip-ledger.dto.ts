import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';
import {
  TIP_SCOPES,
  TIP_SPLIT_METHODS,
  type TipScope,
  type TipSplitMethod,
} from '../../../application/tip-agreements.service';
import {
  TIP_SETTLEMENT_METHODS,
  type TipSettlementMethod,
} from '../../../application/tip-settlements.service';

const MAX_MEMBERS = 100;
const AMOUNT_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

export class TipOverviewQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22T23:00:00.000Z' })
  @IsOptional()
  @IsISO8601({ strict: true })
  paidUpTo?: string;
}

export class TipHistoryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  before?: string;
}

class SettleTipsDto {
  @ApiProperty({ enum: TIP_SETTLEMENT_METHODS })
  @IsIn(TIP_SETTLEMENT_METHODS)
  method!: TipSettlementMethod;

  @ApiProperty({ example: '2026-12-22T23:00:00.000Z' })
  @IsISO8601({ strict: true })
  paidUpTo!: string;

  @ApiProperty({ example: '15000' })
  @Matches(AMOUNT_PATTERN)
  expectedAmount!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @TrimmedString({ max: 500, allowEmpty: true })
  note?: string;
}

export class SettleOwnTipsDto extends SettleTipsDto {
  @ApiProperty()
  @IsUUID()
  staffUserId!: string;
}

export class SettlePoolTipsDto extends SettleTipsDto {
  @ApiProperty()
  @IsUUID()
  agreementId!: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_MEMBERS)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  participantIds!: string[];
}

export class VoidTipSettlementDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @TrimmedString({ max: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class TipMemberDto {
  @ApiProperty()
  @IsUUID()
  staffUserId!: string;

  @ApiPropertyOptional({ example: 25 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percent?: number;
}

export class ProposeTipAgreementDto {
  @ApiProperty({ enum: TIP_SCOPES })
  @IsIn(TIP_SCOPES)
  scope!: TipScope;

  @ApiProperty({ enum: TIP_SPLIT_METHODS })
  @IsIn(TIP_SPLIT_METHODS)
  splitMethod!: TipSplitMethod;

  @ApiProperty({ type: [TipMemberDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_MEMBERS)
  @ValidateNested({ each: true })
  @Type(() => TipMemberDto)
  members!: TipMemberDto[];
}

export class UpdateTipSettingsDto {
  @ApiProperty()
  @IsBoolean()
  tipZoneAttribution!: boolean;
}
