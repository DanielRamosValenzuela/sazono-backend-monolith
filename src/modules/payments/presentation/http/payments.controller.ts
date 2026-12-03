import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CheckPaymentIntegrityService } from '../../application/check-payment-integrity.service';
import { CreateBillSplitService } from '../../application/create-bill-split.service';
import { GetCurrentBillSplitService } from '../../application/get-current-bill-split.service';
import { ListBillPaymentsService } from '../../application/list-bill-payments.service';
import { PayBillService } from '../../application/pay-bill.service';
import {
  BillSplitResponseDto,
  CreateBillSplitDto,
  PayStaffBillDto,
  PaymentResultResponseDto,
  PaymentSummaryResponseDto,
} from './dto/payments.dto';
import {
  PaymentIntegrityQueryDto,
  PaymentIntegrityReportResponseDto,
} from './dto/payment-integrity.dto';

@ApiTags('payments')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('payments'))
export class PaymentsController {
  constructor(
    private readonly payBillService: PayBillService,
    private readonly listBillPaymentsService: ListBillPaymentsService,
    private readonly createBillSplitService: CreateBillSplitService,
    private readonly getCurrentBillSplitService: GetCurrentBillSplitService,
    private readonly checkPaymentIntegrityService: CheckPaymentIntegrityService,
  ) {}

  @Post('bills/:billId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Registra un pago total o parcial de una cuenta desde caja, supervisor o admin. En sesiones de mesa virtual tambien puede cobrar un mesero.',
  })
  payBill(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('billId') billId: string,
    @Body() dto: PayStaffBillDto,
  ): Promise<PaymentResultResponseDto> {
    return this.payBillService.execute(authUser, billId, dto);
  }

  @Get('bills/:billId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Lista los pagos registrados sobre una cuenta.',
  })
  listBillPayments(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('billId') billId: string,
  ): Promise<PaymentSummaryResponseDto[]> {
    return this.listBillPaymentsService.execute(authUser, billId);
  }

  @Post('bills/:billId/splits')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Divide el saldo pendiente de la cuenta entre participantes con split BY_AMOUNT.',
  })
  createBillSplit(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('billId') billId: string,
    @Body() dto: CreateBillSplitDto,
  ): Promise<BillSplitResponseDto> {
    return this.createBillSplitService.executeForStaff(authUser, billId, dto);
  }

  @Get('bills/:billId/splits/current')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Retorna el split activo de la cuenta, si existe.',
  })
  getCurrentBillSplit(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('billId') billId: string,
  ): Promise<BillSplitResponseDto | null> {
    return this.getCurrentBillSplitService.executeForStaff(authUser, billId);
  }

  @Get('integrity')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Salud de cobros: revisa que el saldo de las cuentas, los reembolsos, los cobros de terminal y los intentos de pago cuadren. Requiere rol ADMIN.',
  })
  getPaymentIntegrity(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: PaymentIntegrityQueryDto,
  ): Promise<PaymentIntegrityReportResponseDto> {
    return this.checkPaymentIntegrityService.executeForStaff(
      authUser,
      query.days,
    );
  }
}
