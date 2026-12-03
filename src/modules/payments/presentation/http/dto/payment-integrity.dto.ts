import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { PAYMENT_INTEGRITY_CHECK_CODES } from '../../../application/check-payment-integrity.service';
import type { PaymentIntegrityCheckCode } from '../../../application/check-payment-integrity.service';

export const PAYMENT_INTEGRITY_MAX_DAYS = 366;

export class PaymentIntegrityQueryDto {
  @ApiPropertyOptional({
    example: 30,
    minimum: 1,
    maximum: PAYMENT_INTEGRITY_MAX_DAYS,
    description:
      'Dias hacia atras que se revisan, contados desde la ultima modificacion de la cuenta, el pago, el cobro o el intento.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PAYMENT_INTEGRITY_MAX_DAYS)
  days?: number;
}

export class PaymentIntegrityFindingResponseDto {
  @ApiProperty({ enum: PAYMENT_INTEGRITY_CHECK_CODES })
  code!: PaymentIntegrityCheckCode;

  @ApiProperty({ description: 'Cantidad total de registros que incumplen.' })
  count!: number;

  @ApiProperty({
    type: [String],
    description: 'Hasta 10 ids de ejemplo para investigar en la base.',
  })
  sampleIds!: string[];
}

export class PaymentIntegrityReportResponseDto {
  @ApiProperty()
  checkedAt!: string;

  @ApiProperty()
  windowDays!: number;

  @ApiProperty({
    description: 'true cuando ninguna verificacion encontro registros.',
  })
  ok!: boolean;

  @ApiProperty({ type: [PaymentIntegrityFindingResponseDto] })
  findings!: PaymentIntegrityFindingResponseDto[];
}
