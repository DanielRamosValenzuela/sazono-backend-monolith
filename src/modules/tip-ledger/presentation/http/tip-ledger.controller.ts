import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { MyTipsService } from '../../application/my-tips.service';
import { TipAgreementsService } from '../../application/tip-agreements.service';
import type { TipRequestMeta } from '../../application/tip-ledger-support';
import { TipSettlementsService } from '../../application/tip-settlements.service';
import {
  ProposeTipAgreementDto,
  SettleOwnTipsDto,
  SettlePoolTipsDto,
  TipHistoryQueryDto,
  TipOverviewQueryDto,
  UpdateTipSettingsDto,
  VoidTipSettlementDto,
} from './dto/tip-ledger.dto';

const MONEY_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

function readMeta(request: Request): TipRequestMeta {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, 200) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

@ApiTags('tip-ledger')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@Controller(buildVersionedControllerPath('branches/:branchId/tip-ledger'))
export class TipLedgerController {
  constructor(
    private readonly settlements: TipSettlementsService,
    private readonly agreements: TipAgreementsService,
    private readonly mine: MyTipsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Propinas pendientes por persona, fondo común y sin asignar.',
  })
  overview(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: TipOverviewQueryDto,
  ) {
    return this.settlements.overview(authUser, branchId, query.paidUpTo);
  }

  @Get('settlements')
  @ApiOperation({ summary: 'Historial de entregas de propinas.' })
  history(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: TipHistoryQueryDto,
  ) {
    return this.settlements.history(authUser, branchId, query);
  }

  @Get('settlements/:settlementId')
  @ApiOperation({ summary: 'Entrega con el detalle de sus pagos.' })
  detail(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ) {
    return this.settlements.detail(authUser, branchId, settlementId);
  }

  @Post('settlements/own')
  @Throttle(MONEY_THROTTLE)
  @ApiOperation({
    summary: 'Registra la entrega de las propinas de un mesero.',
  })
  settleOwn(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: SettleOwnTipsDto,
    @Req() request: Request,
  ) {
    return this.settlements.settle(
      authUser,
      branchId,
      { ...dto, kind: 'OWN' },
      readMeta(request),
    );
  }

  @Post('settlements/pool')
  @Throttle(MONEY_THROTTLE)
  @ApiOperation({ summary: 'Registra la entrega del fondo común.' })
  settlePool(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: SettlePoolTipsDto,
    @Req() request: Request,
  ) {
    return this.settlements.settle(
      authUser,
      branchId,
      { ...dto, kind: 'POOL' },
      readMeta(request),
    );
  }

  @Post('settlements/:settlementId/void')
  @HttpCode(200)
  @Throttle(MONEY_THROTTLE)
  @ApiOperation({ summary: 'Anula una entrega sin borrarla.' })
  voidSettlement(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
    @Body() dto: VoidTipSettlementDto,
    @Req() request: Request,
  ) {
    return this.settlements.void(
      authUser,
      branchId,
      settlementId,
      dto.reason,
      readMeta(request),
    );
  }

  @Get('agreements')
  @ApiOperation({ summary: 'Acuerdo de reparto, versiones y candidatos.' })
  listAgreements(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ) {
    return this.agreements.overview(authUser, branchId);
  }

  @Post('agreements')
  @Throttle(MONEY_THROTTLE)
  @ApiOperation({ summary: 'Propone una nueva versión del acuerdo (ADMIN).' })
  propose(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: ProposeTipAgreementDto,
    @Req() request: Request,
  ) {
    return this.agreements.propose(authUser, branchId, dto, readMeta(request));
  }

  @Post('agreements/:agreementId/end')
  @HttpCode(200)
  @Throttle(MONEY_THROTTLE)
  @ApiOperation({ summary: 'Termina un acuerdo (ADMIN).' })
  end(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('agreementId', ParseUUIDPipe) agreementId: string,
    @Req() request: Request,
  ) {
    return this.agreements.end(
      authUser,
      branchId,
      agreementId,
      readMeta(request),
    );
  }

  @Put('settings')
  @ApiOperation({ summary: 'Atribución de propinas por zona (ADMIN).' })
  updateSettings(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: UpdateTipSettingsDto,
    @Req() request: Request,
  ) {
    return this.agreements.setZoneAttribution(
      authUser,
      branchId,
      dto.tipZoneAttribution,
      readMeta(request),
    );
  }

  @Get('me')
  @ApiOperation({ summary: 'Mis propinas: pendientes, acuerdo y entregas.' })
  me(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: TipHistoryQueryDto,
  ) {
    return this.mine.overview(authUser, branchId, query);
  }

  @Get('me/lines/:lineId')
  @ApiOperation({ summary: 'Detalle por pago de una entrega propia.' })
  myDelivery(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
  ) {
    return this.mine.delivery(authUser, branchId, lineId);
  }

  @Post('me/lines/:lineId/acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirma que recibí una entrega.' })
  acknowledge(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
  ) {
    return this.mine.acknowledge(authUser, branchId, lineId);
  }

  @Post('me/agreements/:agreementId/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Acepto el acuerdo de reparto.' })
  accept(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('agreementId', ParseUUIDPipe) agreementId: string,
    @Req() request: Request,
  ) {
    return this.agreements.decide(
      authUser,
      branchId,
      agreementId,
      'accept',
      readMeta(request),
    );
  }

  @Post('me/agreements/:agreementId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rechazo el acuerdo pendiente.' })
  reject(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('agreementId', ParseUUIDPipe) agreementId: string,
    @Req() request: Request,
  ) {
    return this.agreements.decide(
      authUser,
      branchId,
      agreementId,
      'reject',
      readMeta(request),
    );
  }

  @Post('me/agreements/:agreementId/withdraw')
  @HttpCode(200)
  @ApiOperation({ summary: 'Me retiro del acuerdo vigente.' })
  withdraw(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('agreementId', ParseUUIDPipe) agreementId: string,
    @Req() request: Request,
  ) {
    return this.agreements.decide(
      authUser,
      branchId,
      agreementId,
      'withdraw',
      readMeta(request),
    );
  }
}
