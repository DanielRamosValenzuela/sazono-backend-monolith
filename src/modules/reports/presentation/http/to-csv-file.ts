import { StreamableFile } from '@nestjs/common';
import type { CsvDownload } from '../../application/get-sales-by-order.service';

export function toCsvFile(download: CsvDownload): StreamableFile {
  return new StreamableFile(download.stream, {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${download.filename}"`,
  });
}
