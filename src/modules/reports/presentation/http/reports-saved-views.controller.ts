import {
  Body,
  Controller,
  Delete,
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
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import {
  SavedViewsService,
  type SavedViewSaveResponse,
  type SavedViewsImportResponse,
  type SavedViewsListResponse,
} from '../../application/saved-views.service';
import {
  ImportSavedViewsDto,
  SavedViewBodyDto,
} from './dto/reports-saved-views.dto';

@ApiTags('reports')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('reports'))
export class ReportsSavedViewsController {
  constructor(private readonly savedViewsService: SavedViewsService) {}

  @Get('branches/:branchId/saved-views')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Vistas guardadas de reportes del usuario autenticado en la sucursal (privadas, máximo 20). ADMIN, SUPERVISOR y CASHIER.',
  })
  list(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ): Promise<SavedViewsListResponse> {
    return this.savedViewsService.list(authUser, branchId);
  }

  @Post('branches/:branchId/saved-views')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Guarda una vista de reportes. Si ya existe una con el mismo nombre (sin distinguir mayúsculas) la reemplaza. Máximo 20 por usuario y sucursal.',
  })
  save(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: SavedViewBodyDto,
  ): Promise<SavedViewSaveResponse> {
    return this.savedViewsService.save(authUser, branchId, dto);
  }

  @Post('branches/:branchId/saved-views/import')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Importa vistas guardadas localmente en el navegador. Idempotente por nombre; omite las que ya existen o exceden el cupo.',
  })
  import(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: ImportSavedViewsDto,
  ): Promise<SavedViewsImportResponse> {
    return this.savedViewsService.import(authUser, branchId, dto.views);
  }

  @Delete('branches/:branchId/saved-views/:viewId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({ summary: 'Elimina una vista guardada propia.' })
  remove(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('viewId', ParseUUIDPipe) viewId: string,
  ): Promise<void> {
    return this.savedViewsService.remove(authUser, branchId, viewId);
  }
}
