import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { QrReceiptService } from '../../application/qr-receipt.service';
import { QrReceiptResponseDto } from './dto/qr-receipt.dto';

@ApiTags('qr')
@Controller(buildVersionedControllerPath('qr'))
export class QrReceiptController {
  constructor(private readonly receipts: QrReceiptService) {}

  @Get('tables/:qrToken/bills/:billId/receipt')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Comprobante de pago de una cuenta de la mesa con al menos un pago aprobado: lineas, totales, propina, pagos y boletas. Endpoint publico.',
  })
  getReceipt(
    @Param('qrToken') qrToken: string,
    @Param('billId', ParseUUIDPipe) billId: string,
  ): Promise<QrReceiptResponseDto> {
    return this.receipts.getReceipt(qrToken, billId);
  }

  @Get('tables/:qrToken/bills/:billId/tax-documents/:documentId/pdf')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Descarga el PDF de una boleta emitida de la cuenta, validando mesa, cuenta y documento. Endpoint publico.',
  })
  async getPdf(
    @Param('qrToken') qrToken: string,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ): Promise<StreamableFile> {
    const { data, fileName } = await this.receipts.getPdf(
      qrToken,
      billId,
      documentId,
    );

    return new StreamableFile(data, {
      type: 'application/pdf',
      disposition: `inline; filename="${fileName}"`,
    });
  }
}
