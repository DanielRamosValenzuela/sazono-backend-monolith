import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { ipOnlyThrottleTracker } from '../../../../common/http/ip-throttle-tracker';
import { RequirePlatformOwner } from '../../../auth/decorators/require-platform-owner.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import { CreateLeadService } from '../../application/create-lead.service';
import { ListLeadsService } from '../../application/list-leads.service';
import { UpdateLeadStatusService } from '../../application/update-lead-status.service';
import {
  CreateLeadDto,
  LeadResponseDto,
  LeadSummaryResponseDto,
  ListLeadsQueryDto,
  PaginatedLeadsResponseDto,
  UpdateLeadStatusDto,
} from './dto/leads.dto';

@ApiTags('leads')
@Controller(buildVersionedControllerPath('leads'))
export class LeadsController {
  constructor(
    private readonly createLeadService: CreateLeadService,
    private readonly listLeadsService: ListLeadsService,
    private readonly updateLeadStatusService: UpdateLeadStatusService,
  ) {}

  @Post()
  @Throttle({
    default: { limit: 3, ttl: 60_000, getTracker: ipOnlyThrottleTracker },
  })
  @ApiOperation({
    summary:
      'Registra un lead desde la landing publica (contacto o solicitud de demo). Sin autenticacion.',
  })
  create(@Body() dto: CreateLeadDto): Promise<LeadResponseDto> {
    return this.createLeadService.execute(dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Lista los leads capturados, mas recientes primero. Sin parametros devuelve un arreglo (maximo 200); con q, status, limit u offset devuelve { items, total, limit, offset }.',
  })
  list(
    @Query() query: ListLeadsQueryDto,
  ): Promise<LeadResponseDto[] | PaginatedLeadsResponseDto> {
    return this.listLeadsService.execute(query);
  }

  @Get('summary')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cuenta los leads por estado.' })
  summary(): Promise<LeadSummaryResponseDto> {
    return this.listLeadsService.summary();
  }

  @Patch(':leadId')
  @RequirePlatformOwner()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.PLATFORM_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Cambia el estado de seguimiento de un lead. Solo el propietario de la plataforma; SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED.',
  })
  updateStatus(
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @Body() dto: UpdateLeadStatusDto,
  ): Promise<LeadResponseDto> {
    return this.updateLeadStatusService.execute(leadId, dto);
  }
}
