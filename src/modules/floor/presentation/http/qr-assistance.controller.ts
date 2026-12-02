import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { TableAssistanceService } from '../../application/table-assistance.service';
import { QrAssistanceResponseDto, RequestAssistanceDto } from './dto/floor.dto';

@ApiTags('qr')
@Controller(buildVersionedControllerPath('qr'))
export class QrAssistanceController {
  constructor(
    private readonly tableAssistanceService: TableAssistanceService,
  ) {}

  @Post('tables/:qrToken/assistance')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'El comensal avisa al staff desde el QR: llamar al mesero (WAITER) o pedir la cuenta (BILL). Endpoint publico; repetir el mismo aviso dentro de 30 segundos no vuelve a notificar.',
  })
  requestAssistance(
    @Param('qrToken') qrToken: string,
    @Body() dto: RequestAssistanceDto,
  ): Promise<QrAssistanceResponseDto> {
    return this.tableAssistanceService.request(qrToken, dto.type);
  }
}
