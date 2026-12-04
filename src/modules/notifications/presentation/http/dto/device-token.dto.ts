import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const DEVICE_PLATFORMS = ['android', 'ios', 'web'] as const;
const DEVICE_LOCALES = ['es', 'en'] as const;

export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export class RegisterDeviceTokenDto {
  @ApiProperty({ example: 'f7z9...' })
  @IsString()
  @MinLength(20)
  @MaxLength(4096)
  fcmToken!: string;

  @ApiProperty({ enum: DEVICE_PLATFORMS })
  @IsIn(DEVICE_PLATFORMS)
  platform!: DevicePlatform;

  @ApiPropertyOptional({ enum: DEVICE_LOCALES, default: 'es' })
  @IsOptional()
  @IsIn(DEVICE_LOCALES)
  locale?: (typeof DEVICE_LOCALES)[number];
}

export class UnregisterDeviceTokenDto {
  @ApiProperty({ example: 'f7z9...' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  fcmToken!: string;
}

export class UpdateDeviceTokenSoundDto {
  @ApiProperty({ example: 'f7z9...' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  fcmToken!: string;

  @ApiProperty()
  @IsBoolean()
  soundEnabled!: boolean;
}

export class DeviceTokenSoundQueryDto {
  @ApiProperty({ example: 'f7z9...' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  fcmToken!: string;
}
