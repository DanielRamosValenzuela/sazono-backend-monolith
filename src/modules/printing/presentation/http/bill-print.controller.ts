import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { API_V1_PREFIX } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { BillPrintService } from '../../application/bill-print.service';
import { PrintBillDocumentDto, PrintZReportDto } from './dto/printing.dto';

@ApiTags('print')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@Controller(`${API_V1_PREFIX}/branches/:branchId/print`)
export class BillPrintController {
  constructor(private readonly billPrint: BillPrintService) {}

  @Get('receipt-printers')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Impresoras activas marcadas para cuentas y comprobantes. ADMIN, SUPERVISOR, CASHIER y WAITER.',
  })
  listReceiptPrinters(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ) {
    return this.billPrint.listReceiptPrinters(user, branchId);
  }

  @Post('bills/:billId/precuenta')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Encola la impresión de la cuenta (precuenta) con la propina sugerida. ADMIN, SUPERVISOR, CASHIER y WAITER.',
  })
  printPreBill(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body() dto: PrintBillDocumentDto,
  ) {
    return this.billPrint.printPreBill(user, branchId, billId, dto);
  }

  @Post('bills/:billId/receipt')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Encola la impresión del comprobante de pago de una cuenta con al menos un pago. ADMIN, SUPERVISOR, CASHIER y WAITER.',
  })
  printPaymentReceipt(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body() dto: PrintBillDocumentDto,
  ) {
    return this.billPrint.printPaymentReceipt(user, branchId, billId, dto);
  }

  @Post('refunds/:refundId/credit-note')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Encola el comprobante interno de un reembolso completado. ADMIN, SUPERVISOR y CASHIER.',
  })
  printRefundSlip(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @Body() dto: PrintBillDocumentDto,
  ) {
    return this.billPrint.printRefundSlip(user, branchId, refundId, dto);
  }

  @Post('z-report')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Encola la impresión del Z diario. ADMIN, SUPERVISOR y CASHIER (el cajero solo recibe su cierre de caja).',
  })
  printZReport(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: PrintZReportDto,
  ) {
    return this.billPrint.printZReport(user, branchId, dto);
  }
}
