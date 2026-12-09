import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CopyMenuToBranchService } from '../../application/copy-menu-to-branch.service';
import { ExportMenuService } from '../../application/export-menu.service';
import { ImportMenuService } from '../../application/import-menu.service';
import {
  CopyMenuToBranchDto,
  ExportMenuQueryDto,
  ImportMenuDto,
  ImportMenuResponseDto,
  ImportReportDto,
} from './dto/menu-transfer.dto';
import { MenuImportUpload } from './menu-import-upload.decorator';
import { NoImpersonation } from '../../../auth/decorators/impersonation.decorators';

const PREVIEW_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
const APPLY_THROTTLE = { default: { limit: 6, ttl: 60_000 } };

@ApiTags('menus')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('menus'))
export class MenuTransferController {
  constructor(
    private readonly exportMenuService: ExportMenuService,
    private readonly importMenuService: ImportMenuService,
    private readonly copyMenuToBranchService: CopyMenuToBranchService,
  ) {}

  @Get(':menuId/export')
  @NoImpersonation()
  @Throttle(PREVIEW_THROTTLE)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/json', 'text/csv')
  @ApiOperation({
    summary:
      'Descarga la carta como archivo. format=json (por defecto) trae la carta completa y sirve para importarla en otra sucursal; format=csv trae una fila por producto para editar precios en una planilla. Solo ADMIN.',
  })
  @ApiOkResponse({
    description: 'Archivo adjunto (Content-Disposition: attachment).',
  })
  async exportMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Query() query: ExportMenuQueryDto,
  ): Promise<StreamableFile> {
    const file = await this.exportMenuService.execute(
      authUser,
      menuId,
      query.format ?? 'json',
    );

    return new StreamableFile(Buffer.from(file.content, 'utf8'), {
      type: file.contentType,
      disposition: `attachment; filename="${file.filename}"`,
    });
  }

  @Post('import/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(PREVIEW_THROTTLE)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @MenuImportUpload()
  @ApiOperation({
    summary:
      'Revisa un archivo JSON o CSV sin escribir nada y devuelve el informe de errores y advertencias. Campo multipart "file" de hasta 1 MB. Solo ADMIN.',
  })
  @ApiOkResponse({ type: ImportReportDto })
  previewImport(
    @CurrentAuthUser() authUser: JwtPayload,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: ImportMenuDto,
  ): Promise<ImportReportDto> {
    return this.importMenuService.preview(authUser, file, dto);
  }

  @Post('import')
  @Throttle(APPLY_THROTTLE)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @MenuImportUpload()
  @ApiOperation({
    summary:
      'Crea una carta nueva en borrador con el contenido del archivo. Con errores responde 422 MENU_IMPORT_INVALID y el informe. Nunca modifica cartas existentes. Solo ADMIN.',
  })
  @ApiCreatedResponse({ type: ImportMenuResponseDto })
  importMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: ImportMenuDto,
  ): Promise<ImportMenuResponseDto> {
    return this.importMenuService.apply(authUser, file, dto);
  }

  @Post(':menuId/copy-to-branch/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(PREVIEW_THROTTLE)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Revisa la copia de una carta a otra sucursal del mismo restaurante sin escribir nada. Requiere ADMIN en ambas sucursales.',
  })
  @ApiOkResponse({ type: ImportReportDto })
  previewCopy(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: CopyMenuToBranchDto,
  ): Promise<ImportReportDto> {
    return this.copyMenuToBranchService.preview(authUser, menuId, dto);
  }

  @Post(':menuId/copy-to-branch')
  @Throttle(APPLY_THROTTLE)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Copia una carta (cualquier estado) a otra sucursal del mismo restaurante como borrador nuevo. Requiere ADMIN en ambas sucursales.',
  })
  @ApiCreatedResponse({ type: ImportMenuResponseDto })
  copyToBranch(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: CopyMenuToBranchDto,
  ): Promise<ImportMenuResponseDto> {
    return this.copyMenuToBranchService.apply(authUser, menuId, dto);
  }
}
