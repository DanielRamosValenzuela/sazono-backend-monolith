import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { API_V1_PREFIX } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CardTerminalsService } from '../../application/card-terminals.service';
import { TerminalChargesService } from '../../application/terminal-charges.service';
import {
  CreateCardTerminalDto,
  CreateTerminalChargeDto,
  ListTerminalChargesQueryDto,
  ResolveTerminalChargeDto,
  UpdateCardTerminalDto,
} from './dto/card-terminals.dto';
import { NoImpersonation } from '../../../auth/decorators/impersonation.decorators';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
const MAX_IP_LENGTH = 200;

function readRequestMeta(request: Request) {
  const userAgent = request.headers['user-agent'];

  return {
    ip: request.ip?.slice(0, MAX_IP_LENGTH) ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

@ApiTags('card-terminals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@Controller(`${API_V1_PREFIX}/branches/:branchId/card-terminals`)
export class CardTerminalsController {
  constructor(private readonly terminals: CardTerminalsService) {}

  @Get()
  @ApiOperation({ summary: 'Lista los terminales de tarjeta de la sucursal.' })
  list(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query('active') active?: string,
  ) {
    return this.terminals.list(user, branchId, active === 'true');
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Registra un terminal. Requiere ADMIN.' })
  create(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateCardTerminalDto,
  ) {
    return this.terminals.create(user, branchId, dto);
  }

  @Patch(':terminalId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Actualiza un terminal. Requiere ADMIN.' })
  update(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('terminalId', ParseUUIDPipe) terminalId: string,
    @Body() dto: UpdateCardTerminalDto,
  ) {
    return this.terminals.update(user, branchId, terminalId, dto);
  }

  @Delete(':terminalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Borra un terminal sin cobros. Requiere ADMIN.',
  })
  async remove(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('terminalId', ParseUUIDPipe) terminalId: string,
  ): Promise<void> {
    await this.terminals.remove(user, branchId, terminalId);
  }
}

@ApiTags('card-terminals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProfileTypeGuard)
@RequireProfileType(LoginProfileType.STAFF)
@Controller(`${API_V1_PREFIX}/branches/:branchId/terminal-charges`)
export class TerminalChargesController {
  constructor(private readonly charges: TerminalChargesService) {}

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Envia un cobro al terminal de tarjeta. Requiere el header Idempotency-Key.',
  })
  create(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateTerminalChargeDto,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException({
        message: 'Falta el header Idempotency-Key.',
        code: 'TERMINAL_IDEMPOTENCY_KEY_REQUIRED',
      });
    }

    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new BadRequestException({
        message:
          'Idempotency-Key debe tener entre 8 y 100 caracteres: letras, numeros, punto, guion, guion bajo o dos puntos.',
        code: 'TERMINAL_IDEMPOTENCY_KEY_INVALID',
      });
    }

    return this.charges.create(user, branchId, dto, idempotencyKey);
  }

  @Get()
  @ApiOperation({
    summary:
      'Lista cobros de terminal, los mas recientes primero (50 por defecto, max 100). Paginacion por cursor: pasa createdAt e id del ultimo cobro recibido como before y beforeId.',
  })
  list(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: ListTerminalChargesQueryDto,
  ) {
    return this.charges.list(user, branchId, {
      billId: query.billId,
      activeOnly: query.active === 'true',
      before: query.before,
      beforeId: query.beforeId,
      limit: query.limit,
    });
  }

  @Get(':chargeId')
  @NoImpersonation()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Estado de un cobro. Consulta al terminal si sigue en curso.',
  })
  get(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ) {
    return this.charges.get(user, branchId, chargeId);
  }

  @Post(':chargeId/cancel')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Cancela un cobro que el cliente aun no paga.' })
  cancel(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ) {
    return this.charges.cancel(user, branchId, chargeId);
  }

  @Post(':chargeId/resolve')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Resuelve a mano un cobro dudoso (UNKNOWN) con el voucher en la mano. ADMIN resuelve directo; SUPERVISOR y CASHIER necesitan el PIN de un administrador (403 TERMINAL_RESOLVE_NEEDS_APPROVAL con la lista de aprobadores).',
  })
  resolve(
    @CurrentAuthUser() user: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
    @Body() dto: ResolveTerminalChargeDto,
    @Req() request: Request,
  ) {
    return this.charges.resolve(
      user,
      branchId,
      chargeId,
      dto,
      readRequestMeta(request),
    );
  }
}
