import { Injectable, Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { ExportFormat } from '../presentation/http/dto/menu-transfer.dto';
import { productsToCsv } from './menu-transfer/menu-csv';
import { buildTransferDocument } from './menu-transfer/menu-export-builder';
import {
  loadMenuTransferSource,
  loadMenuTransferTranslations,
} from './menu-transfer/menu-transfer-source';

const MAX_SLUG_LENGTH = 40;

export type MenuExportFile = {
  content: string;
  filename: string;
  contentType: string;
};

export function buildExportFilename(
  menuName: string,
  version: number,
  format: ExportFormat,
): string {
  const slug = menuName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');

  return `carta-${slug === '' ? 'carta' : slug}-v${version}.${format}`;
}

@Injectable()
export class ExportMenuService {
  private readonly logger = new Logger(ExportMenuService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuId: string,
    format: ExportFormat = 'json',
  ): Promise<MenuExportFile> {
    const menu = await loadMenuTransferSource(this.prisma, menuId);
    const access = await this.branchAccessService.ensureAccess(
      authUser,
      menu.branchId,
      [Role.ADMIN],
    );
    const translations = await loadMenuTransferTranslations(this.prisma, menu);
    const document = buildTransferDocument({
      menu,
      branchName: menu.branch.name,
      translations,
      exportedAt: new Date(),
    });

    this.logger.log(
      JSON.stringify({
        event: 'menu-export',
        menuId,
        branchId: menu.branchId,
        staffUserId: access.staffUserId,
        format,
      }),
    );

    return {
      content:
        format === 'csv'
          ? productsToCsv(document)
          : `${JSON.stringify(document, null, 2)}\n`,
      filename: buildExportFilename(menu.name, menu.version, format),
      contentType:
        format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/json; charset=utf-8',
    };
  }
}
