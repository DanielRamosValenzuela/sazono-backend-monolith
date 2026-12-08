import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SettingChangeDto {
  @ApiProperty({ example: 'mail.leadNotifyEmails', maxLength: 80 })
  @IsString()
  @MaxLength(80)
  key!: string;

  @ApiProperty({
    example: 0,
    description:
      'Versión que leyó el cliente. 0 significa que el ajuste aún no tiene fila en la base.',
  })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiPropertyOptional({
    description:
      'Valor nuevo (tipado según el ajuste). No se combina con reset.',
  })
  @IsOptional()
  @Allow()
  value?: unknown;

  @ApiPropertyOptional({
    description: 'true para volver al valor del entorno o al defecto.',
  })
  @IsOptional()
  @Allow()
  reset?: unknown;
}

export class UpdatePlatformSettingsDto {
  @ApiProperty({ type: [SettingChangeDto], maxItems: 20 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SettingChangeDto)
  changes!: SettingChangeDto[];

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Obligatorio (mínimo 10 caracteres) en ajustes sensibles.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class SettingsHistoryQueryDto {
  @ApiPropertyOptional({ example: 'mail.from', maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  key?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
