import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Matches, Max, Min, MinLength } from 'class-validator';
import { TrimmedString } from '../../../../../common/validation/trimmed-string.decorator';

export class SetRestaurantPlatformFeeDto {
  @ApiProperty({ example: 150, description: 'Puntos base: 100 = 1%.' })
  @IsInt()
  @Min(0)
  @Max(10000)
  feeBps!: number;

  @ApiProperty({
    example: '2027-01',
    description:
      'Mes que se mostro a quien confirma; si ya no es, responde 409.',
  })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  effectiveMonth!: string;

  @ApiProperty({ example: 'Acuerdo comercial firmado' })
  @TrimmedString({ max: 500 })
  @MinLength(3)
  reason!: string;
}

export class RestaurantPlatformFeeResponseDto {
  @ApiProperty({ example: 100 })
  platformFeeBps!: number;

  @ApiProperty({ example: '2027-01' })
  platformFeeNextMonth!: string;

  @ApiProperty({ example: 150, nullable: true, type: Number })
  platformFeeScheduledBps!: number | null;
}
