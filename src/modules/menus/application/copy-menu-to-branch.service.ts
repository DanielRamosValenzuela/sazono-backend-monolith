import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { ImportReport } from '../domain/menu-transfer';
import type { CopyMenuToBranchDto } from '../presentation/http/dto/menu-transfer.dto';
import { buildTransferDocument } from './menu-transfer/menu-export-builder';
import {
  loadMenuTransferSource,
  loadMenuTransferTranslations,
} from './menu-transfer/menu-transfer-source';
import {
  loadImportContext,
  runImportPlan,
  type ImportApplied,
  type RunImportInput,
} from './run-import-plan';

export const COPY_NAME_SUFFIX = ' (copia)';
export const MENU_COPY_SAME_BRANCH_CODE = 'MENU_COPY_SAME_BRANCH';

@Injectable()
export class CopyMenuToBranchService {
  private readonly logger = new Logger(CopyMenuToBranchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly configService: ConfigService,
  ) {}

  async preview(
    authUser: JwtPayload,
    menuId: string,
    dto: CopyMenuToBranchDto,
  ): Promise<ImportReport> {
    return runImportPlan(await this.prepare(authUser, menuId, dto), 'preview');
  }

  async apply(
    authUser: JwtPayload,
    menuId: string,
    dto: CopyMenuToBranchDto,
  ): Promise<ImportApplied> {
    return runImportPlan(await this.prepare(authUser, menuId, dto), 'apply');
  }

  private async prepare(
    authUser: JwtPayload,
    menuId: string,
    dto: CopyMenuToBranchDto,
  ): Promise<RunImportInput> {
    const menu = await loadMenuTransferSource(this.prisma, menuId);

    await this.branchAccessService.ensureAccess(authUser, menu.branchId, [
      Role.ADMIN,
    ]);

    if (dto.targetBranchId === menu.branchId) {
      throw new BadRequestException({
        message:
          'La sucursal de destino debe ser distinta de la sucursal de la carta. Para copiar dentro de la misma sucursal usa duplicar.',
        code: MENU_COPY_SAME_BRANCH_CODE,
      });
    }

    const access = await this.branchAccessService.ensureAccess(
      authUser,
      dto.targetBranchId,
      [Role.ADMIN],
    );
    const translations = await loadMenuTransferTranslations(this.prisma, menu);
    const document = buildTransferDocument({
      menu,
      branchName: menu.branch.name,
      translations,
      exportedAt: new Date(),
    });
    const loaded = await loadImportContext(
      this.prisma,
      dto.targetBranchId,
      this.configService.get<string>('SUPABASE_URL')?.trim() || null,
    );

    this.logger.log(
      JSON.stringify({
        event: 'menu-copy-prepared',
        menuId,
        sourceBranchId: menu.branchId,
        targetBranchId: dto.targetBranchId,
        staffUserId: access.staffUserId,
      }),
    );

    return {
      prisma: this.prisma,
      auditService: this.auditService,
      access,
      loaded,
      document,
      source: { format: 'json' },
      options: {
        name: dto.name ?? null,
        nameSuffix: COPY_NAME_SUFFIX,
        createMissingStations: dto.createMissingStations ?? false,
        defaultStationId: dto.defaultStationId ?? null,
      },
      audit: {
        action: 'MENU_COPIED_TO_BRANCH',
        before: {
          sourceMenuId: menu.id,
          sourceBranchId: menu.branchId,
          sourceName: menu.name,
          sourceStatus: menu.status,
        },
      },
    };
  }
}
