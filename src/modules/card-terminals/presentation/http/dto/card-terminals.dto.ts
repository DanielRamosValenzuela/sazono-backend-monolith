import { ApiPropertyOptional } from '@nestjs/swagger';
import { CardTerminalAdapter, PaymentMethod } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  CLP_AMOUNT_MESSAGE,
  CLP_AMOUNT_PATTERN,
  CLP_TIP_MESSAGE,
  CLP_TIP_PATTERN,
} from '../../../../payments/domain/clp-amount';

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

  @Matches(CLP_AMOUNT_PATTERN, { message: CLP_AMOUNT_MESSAGE })
  amount!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(CLP_TIP_PATTERN, { message: CLP_TIP_MESSAGE })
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
