import { ApiProperty } from '@nestjs/swagger';

export class RestaurantBySlugResponseDto {
  @ApiProperty({ example: 'Sazono Bistro' })
  name!: string;

  @ApiProperty({ example: 'sazono-bistro' })
  slug!: string;

  @ApiProperty({ example: true })
  isActive!: boolean;
}
