import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { ReportDateRangeDto } from './reports.dto';

export class ReportCsvQueryDto extends ReportDateRangeDto {
  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json' })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';

  @ApiPropertyOptional({
    enum: ['es', 'en'],
    default: 'es',
    description: 'Idioma del archivo. Solo con format=csv.',
  })
  @IsOptional()
  @IsIn(['es', 'en'])
  locale?: 'es' | 'en';
}

export class WasteReportQueryDto extends ReportCsvQueryDto {}
