import { ApiPropertyOptional } from '@nestjs/swagger';
import { CardTerminalAdapter, PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumberString,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateCardTerminalDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsEnum(CardTerminalAdapter)
  adapter!: CardTerminalAdapter;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  externalId?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateCardTerminalDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  externalId?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class CreateTerminalChargeDto {
  @IsUUID()
  billId!: string;

  @IsUUID()
  terminalId!: string;

  @IsNumberString({ no_symbols: true })
  @MaxLength(12)
  amount!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  @MaxLength(12)
  tipAmount?: string;
}

export class ResolveTerminalChargeDto {
  @IsIn(['APPROVED', 'NOT_CHARGED'])
  resolution!: 'APPROVED' | 'NOT_CHARGED';

  @ApiPropertyOptional({
    description: 'Numero de operacion del voucher. Obligatorio si APPROVED.',
  })
  @IsOptional()
  @IsString()
  @Length(4, 40)
  operationNumber?: string;

  @ApiPropertyOptional({ enum: ['CREDIT_CARD', 'DEBIT_CARD'] })
  @IsOptional()
  @IsIn([PaymentMethod.CREDIT_CARD, PaymentMethod.DEBIT_CARD])
  paymentMethod?: 'CREDIT_CARD' | 'DEBIT_CARD';

  @IsOptional()
  @IsString()
  @Length(4, 4)
  cardLast4?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class ListTerminalChargesQueryDto {
  @IsOptional()
  @IsUUID()
  billId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  active?: string;

  @IsOptional()
  @IsDateString()
  before?: string;

  @IsOptional()
  @IsUUID()
  beforeId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
